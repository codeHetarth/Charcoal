// Milkdown editor core, CommonMark/GFM presets, theme, and supporting plugins.
import { Editor, rootCtx, defaultValueCtx, editorViewCtx, editorViewOptionsCtx } from "@milkdown/core";
import { bulletListSchema, commonmark, linkSchema, orderedListSchema } from "@milkdown/preset-commonmark";
import { extendListItemSchemaForTask, gfm } from "@milkdown/preset-gfm";
import { nord } from "@milkdown/theme-nord";
import { listener, listenerCtx } from "@milkdown/plugin-listener";
import { prism } from "@milkdown/plugin-prism";
import { history } from "@milkdown/plugin-history";
import { clipboard } from "@milkdown/plugin-clipboard";
import { $prose, getMarkdown, replaceAll } from "@milkdown/utils";
import { Plugin, PluginKey, TextSelection } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";


// References for the sidebar, editor surface, deletion dialogue, and mobile drawer.
const plusBtn = document.getElementById("plusBtn");
const noNotesSpace = document.getElementById("noNotesSpace");
const noteList = document.getElementById("noteList");
const noteTitle = document.getElementById("noteTitle");
const codeArea = document.getElementById("codeArea");
const textAreaMount = document.getElementById("textArea");
const deleteBtn = document.getElementById("deleteBtn");
const exportBtn = document.getElementById("exportBtn");
const codeViewBtn = document.getElementById("codeViewBtn");
const previewViewBtn = document.getElementById("previewViewBtn");
const deleteModal = document.getElementById("deleteModal");
const deleteConfirmBtn = document.getElementById("deleteConfirmBtn");
const deleteCancelBtn = document.getElementById("deleteCancelBtn");
const textDiv = document.querySelector(".text-div");
const layout = document.querySelector(".layout");
const notesListBtn = document.getElementById("notesListBtn");
const notesBackdrop = document.getElementById("notesBackdrop");
const notesDrawerCloseBtn = document.getElementById("notesDrawerCloseBtn");
const mobileNotesQuery = window.matchMedia("(max-width: 768px)");

// In-memory collection of notes, the identifier of the open note, and the editor instance.
let notes = [];
let currentNoteId = null;
let milkdownEditor = null;

// Debounce handles so successive keystrokes result in a single save and a single preview update.
let saveTimeout = null;
let previewSyncTimeout = null;
// Greater than zero while markdown from the code pane is being applied to the preview.
let codeToPreviewDepth = 0;
// "preview" shows the rendered note. "code" shows the markdown source.
let editorMode = "preview";

const guestBanner = document.getElementById("guestBanner");

// Issues a fetch that always includes session credentials (cookies). //
const apiFetch = (url, options = {}) =>
  fetch(url, { credentials: "include", ...options });

if (textAreaMount) {
  textAreaMount.addEventListener("click", (event) => {
    openEditorLink(event);
  });
}

// Cancels the browser's default for every editor link. Only http, https, and mailto open in a new tab. //
function openEditorLink(event) {
  const target = event.target;
  if (!(target instanceof Element)) return false;

  const anchor = target.closest("a");
  if (!anchor || !textAreaMount.contains(anchor)) return false;

  event.preventDefault();
  event.stopPropagation();

  const href = anchor.getAttribute("href");
  if (!isLinkHref(href)) return true;

  window.open(href, "_blank", "noopener,noreferrer");
  return true;
}

// Returns true when the href uses http, https, or mailto. //
function isLinkHref(href) {
  if (!href) return false;
  try {
    const url = new URL(href, window.location.href);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:";
  } catch {
    return false;
  }
}

/**
 * Normalises stored markdown: repairs escaped link syntax and discards
 * an otherwise empty fenced code block that would otherwise pollute the editor.
 */
function normalizeNoteContent(content) {
  if (!content) return "";
  let next = content.replace(
    /\\\[([^\]]+)\\\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
    "[$1]($2)"
  );
  if (/^```[^\n]*\r?\n(?:\s*\r?\n)*```\s*$/.test(next.trim())) {
    return "";
  }
  return next;
}

// Schema mark used for hyperlinks, if the document schema defines one. //
function getLinkType(state) {
  return state.schema.marks.link || null;
}

// True when the typing cursor currently lies within a link mark. //
function isInsideLink(state) {
  const linkType = getLinkType(state);
  if (!linkType) return false;
  return !!linkType.isInSet(state.storedMarks || state.selection.$from.marks());
}

// True when the selection resides inside a fenced code block. //
function isInCodeBlock(state) {
  return state.selection.$from.parent.type.name === "code_block";
}

// True when the typing cursor is on the final line of a code block (used to leave the block). //
function isOnLastLineOfCodeBlock(state) {
  const { $from, empty } = state.selection;
  if (!empty || !isInCodeBlock(state)) return false;
  return !$from.parent.textContent.slice($from.parentOffset).includes("\n");
}

// True when the typing cursor sits at the end of the code-block content. //
function isAtEndOfCodeBlock(state) {
  const { $from, empty } = state.selection;
  if (!empty || !isInCodeBlock(state)) return false;
  return $from.parentOffset === $from.parent.content.size;
}

// True when the last line of the current code block contains no text. //
function lastLineOfCodeBlockIsEmpty(state) {
  if (!isInCodeBlock(state)) return false;
  const text = state.selection.$from.parent.textContent;
  const lastBreak = text.lastIndexOf("\n");
  return (lastBreak === -1 ? text : text.slice(lastBreak + 1)) === "";
}

// Places the typing cursor in a paragraph immediately after the current block, creating one if needed. //
function insertParagraphAfterBlock(view) {
  const { state } = view;
  const $from = state.selection.$from;
  const paragraphType = state.schema.nodes.paragraph;
  if (!paragraphType || $from.depth < 1) return false;

  const after = $from.after();
  const next = after < state.doc.content.size ? state.doc.nodeAt(after) : null;
  let tr = state.tr;

  if (next && next.isTextblock) {
    tr = tr.setSelection(TextSelection.create(state.doc, after + 1));
  } else {
    tr = tr.insert(after, paragraphType.create());
    tr = tr.setSelection(TextSelection.create(tr.doc, after + 1));
  }

  view.dispatch(tr.scrollIntoView().setMeta("CHARCOAL_LINKS", true));
  return true;
}

// True when the typing cursor is at the trailing edge of a link (so further typing should not extend it). //
function isAtEndOfLink(state) {
  const { $from, empty } = state.selection;
  if (!empty || !isInsideLink(state)) return false;
  if ($from.parentOffset === $from.parent.content.size) return true;
  const after = $from.nodeAfter;
  const linkType = getLinkType(state);
  return !after || !linkType.isInSet(after.marks);
}

// True when the clipboard or pasted string is markdown of the form [label](url). //
function isMarkdownLinkText(text) {
  return /^\[[^\]]+\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)$/.test(text.trim());
}

// True when the string is a standalone http(s) URL. //
function isBareUrlText(text) {
  return /^https?:\/\/\S+$/i.test(text.trim());
}

const PASTE_TAGS = new Set([
  "p", "br", "strong", "em", "b", "i", "s", "del", "code", "pre",
  "ul", "ol", "li", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6",
  "hr", "table", "thead", "tbody", "tr", "th", "td", "a",
]);

const DROP_PASTE_TAGS = new Set([
  "script", "style", "iframe", "object", "embed", "noscript", "template", "svg", "math",
]);

function escapeHtmlText(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Rebuilds clipboard HTML with a fixed set of tags. Scripts, images, and other attributes are dropped. //
function sanitizePastedHtml(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const root = document.createElement("div");

  function appendSafe(parent, node) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.appendChild(document.createTextNode(node.textContent));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = node.tagName.toLowerCase();
    if (DROP_PASTE_TAGS.has(tag)) return;
    if (!PASTE_TAGS.has(tag)) {
      for (const child of node.childNodes) appendSafe(parent, child);
      return;
    }

    const el = document.createElement(tag);
    if (tag === "a") {
      let href = "";
      try {
        const url = new URL(node.getAttribute("href") || "", window.location.href);
        if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:") {
          href = url.href;
        }
      } catch {
        href = "";
      }
      if (!href) {
        for (const child of node.childNodes) appendSafe(parent, child);
        return;
      }
      el.setAttribute("href", href);
    }

    for (const child of node.childNodes) appendSafe(el, child);
    parent.appendChild(el);
  }

  for (const child of template.content.childNodes) appendSafe(root, child);
  return root.innerHTML;
}

/**
 * Replaces empty code blocks with ordinary paragraphs so that a vacant fence
 * does not remain in the document. When `all` is false, only blocks that were
 * already empty in the previous state are converted.
 */
function unwrapEmptyCodeBlocks(state, { all = false, oldState = null } = {}) {
  const paragraphType = state.schema.nodes.paragraph;
  if (!paragraphType) return null;

  const replacements = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name !== "code_block") return;
    if (node.textContent.trim() !== "") return;

    if (!all && oldState) {
      const oldNode = oldState.doc.nodeAt(pos);
      if (!oldNode || oldNode.type.name !== "code_block") return;
    }

    replacements.push({ from: pos, to: pos + node.nodeSize });
  });

  if (replacements.length === 0) return null;

  let tr = state.tr;
  for (let i = replacements.length - 1; i >= 0; i--) {
    tr = tr.replaceWith(replacements[i].from, replacements[i].to, paragraphType.create());
  }
  return tr;
}

/**
 * Converts literal markdown link syntax that are in textblocks into a proper link marks,
 * excluding content that already are in a code block.
 */
function convertMarkdownLinks(state) {
  const linkType = getLinkType(state);
  if (!linkType) return null;

  const replacements = [];
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock || node.type.name === "code_block") return;
    const text = node.textContent;
    const pattern = /\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g;
    let match;
    while ((match = pattern.exec(text))) {
      replacements.push({
        from: pos + 1 + match.index,
        to: pos + 1 + match.index + match[0].length,
        label: match[1],
        href: match[2]
      });
    }
  });

  if (replacements.length === 0) return null;

  let tr = state.tr;
  for (let i = replacements.length - 1; i >= 0; i--) {
    const item = replacements[i];
    tr = tr.replaceWith(
      item.from,
      item.to,
      state.schema.text(item.label, [linkType.create({ href: item.href })])
    );
  }
  return tr.setStoredMarks([]);
}

// Milkdown writes the list spread flag as "true" or "false", while the schema
// requires a boolean. Accept both so lists survive parsing into the preview.
function allowStringSpread(prev) {
  return (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: {
        ...base.attrs,
        spread: {
          ...base.attrs.spread,
          validate(value) {
            if (typeof value === "boolean" || value === "true" || value === "false") return;
            throw new RangeError("Invalid spread value");
          }
        }
      }
    };
  };
}

const looseBulletList = bulletListSchema.extendSchema(allowStringSpread);
const looseOrderedList = orderedListSchema.extendSchema(allowStringSpread);
const looseTaskListItem = extendListItemSchemaForTask.extendSchema(allowStringSpread);

// CommonMark without the default inclusive link mark; a non-inclusive variant is supplied below.
// List schemas are replaced by the spread-tolerant versions.
const commonmarkWithoutLink = commonmark.filter(
  (plugin) =>
    plugin !== linkSchema.ctx &&
    plugin !== linkSchema.mark &&
    plugin !== bulletListSchema.ctx &&
    plugin !== bulletListSchema.node &&
    plugin !== orderedListSchema.ctx &&
    plugin !== orderedListSchema.node
);

const gfmWithoutTaskList = gfm.filter(
  (plugin) =>
    plugin !== extendListItemSchemaForTask.ctx &&
    plugin !== extendListItemSchemaForTask.node
);

const nonInclusiveLink = linkSchema.extendSchema((prev) => (ctx) => ({
  ...prev(ctx),
  inclusive: false
}));

/**
 * Shows "Start Writing..." while the preview is a single empty paragraph.
 * The mount is a div, so the HTML placeholder attribute never appears.
 */
const placeholderPlugin = $prose(() => {
  return new Plugin({
    key: new PluginKey("CHARCOAL_PLACEHOLDER"),
    props: {
      decorations(state) {
        const doc = state.doc;
        const first = doc.firstChild;
        if (
          doc.childCount !== 1 ||
          !first ||
          !first.isTextblock ||
          first.content.size !== 0
        ) {
          return DecorationSet.empty;
        }

        return DecorationSet.create(doc, [
          Decoration.node(0, first.nodeSize, {
            class: "is-editor-empty",
            "data-placeholder": "Start Writing..."
          })
        ]);
      }
    }
  });
});

/**
 * ProseMirror plugin that (a) converts markdown links after edits, (b) unwraps
 * empty code fences, (c) treats pasted URLs as links, and (d) allows the typing cursor
 * to leave a link or code block via keyboard navigation.
 */
const linkBehaviorPlugin = $prose(() => {
  return new Plugin({
    key: new PluginKey("CHARCOAL_LINKS"),
    appendTransaction(transactions, _oldState, newState) {
      if (transactions.some((tr) => tr.getMeta("CHARCOAL_LINKS"))) return null;

      const converted = convertMarkdownLinks(newState);
      if (converted) return converted.setMeta("CHARCOAL_LINKS", true);

      const unwrapped = unwrapEmptyCodeBlocks(newState, { oldState: _oldState });
      if (unwrapped) return unwrapped.setMeta("CHARCOAL_LINKS", true);

      if (isAtEndOfLink(newState) || transactions.some((tr) => tr.getMeta("paste"))) {
        return newState.tr.setStoredMarks([]).setMeta("CHARCOAL_LINKS", true);
      }

      return null;
    },
    props: {
      handlePaste(view, event) {
        const text = event.clipboardData?.getData("text/plain")?.trim() || "";
        if (!text || (!isMarkdownLinkText(text) && !isBareUrlText(text))) return false;

        const { state } = view;
        const from = state.selection.from;
        const to = state.selection.to;
        const linkType = getLinkType(state);
        if (!linkType) return false;

        if (isMarkdownLinkText(text)) {
          view.dispatch(state.tr.insertText(text, from, to));
          return true;
        }

        view.dispatch(
          state.tr
            .replaceWith(from, to, state.schema.text(text, [linkType.create({ href: text })]))
            .setStoredMarks([])
            .setMeta("CHARCOAL_LINKS", true)
        );
        return true;
      },
      handleTextInput(view, from, to, text) {
        if (!isAtEndOfLink(view.state)) return false;
        const linkType = getLinkType(view.state);
        view.dispatch(
          view.state.tr
            .removeStoredMark(linkType)
            .insertText(text, from, to)
            .setMeta("CHARCOAL_LINKS", true)
        );
        return true;
      },
      handleKeyDown(view, event) {
        if (event.key === "Backspace") {
          const { $from, empty } = view.state.selection;
          if (
            empty &&
            $from.parent.type.name === "code_block" &&
            $from.parent.textContent.trim() === ""
          ) {
            const paragraphType = view.state.schema.nodes.paragraph;
            if (paragraphType) {
              view.dispatch(
                view.state.tr
                  .replaceWith($from.before(), $from.after(), paragraphType.create())
                  .setMeta("CHARCOAL_LINKS", true)
              );
              return true;
            }
          }
        }

        if (isInCodeBlock(view.state)) {
          const leaveWithEnter =
            event.key === "Enter" &&
            (event.metaKey || event.ctrlKey || (isAtEndOfCodeBlock(view.state) && lastLineOfCodeBlockIsEmpty(view.state)));
          const leaveWithArrow =
            (event.key === "ArrowDown" && isOnLastLineOfCodeBlock(view.state)) ||
            (event.key === "ArrowRight" && isAtEndOfCodeBlock(view.state));

          if (leaveWithEnter || leaveWithArrow) {
            return insertParagraphAfterBlock(view);
          }
        }

        const linkType = getLinkType(view.state);
        if (!linkType || !isAtEndOfLink(view.state)) return false;

        if (event.key === "ArrowRight") {
          view.dispatch(view.state.tr.removeStoredMark(linkType));
          return true;
        }

        if (event.key === "ArrowDown") {
          return insertParagraphAfterBlock(view);
        }

        if (event.key === "Enter") {
          view.dispatch(view.state.tr.removeStoredMark(linkType));
          return false;
        }

        return false;
      }
    }
  });
});

// Destroys any existing editor and mounts a new Milkdown instance with the given markdown. //
async function createEditor(content) {
  clearPreviewSync();
  const loadedContent = normalizeNoteContent(content || "");

  if (milkdownEditor) {
    await milkdownEditor.destroy();
  }

  try {
    milkdownEditor = await Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, textAreaMount);
        ctx.set(defaultValueCtx, normalizeNoteContent(content || ""));
        ctx.update(editorViewOptionsCtx, (prev) => ({
          ...prev,
          transformPastedHTML(html) {
            const template = document.createElement("template");
            template.innerHTML = html;
            const code = template.content.querySelector("pre, code");
            const text = (code?.textContent || "").trim();
            if (code && (isMarkdownLinkText(text) || isBareUrlText(text))) {
              return `<p>${escapeHtmlText(text)}</p>`;
            }
            return sanitizePastedHtml(html);
          }
        }));
        ctx.get(listenerCtx).markdownUpdated((ctx, markdown) => {
          onEditorContentChange(markdown);
        });
      })
      .config(nord)
      .use(commonmarkWithoutLink)
      .use(looseBulletList)
      .use(looseOrderedList)
      .use(nonInclusiveLink)
      .use(gfmWithoutTaskList)
      .use(looseTaskListItem)
      .use(history)
      .use(prism)
      .use(clipboard)
      .use(linkBehaviorPlugin)
      .use(listener)
      .use(placeholderPlugin)
      .create();

    milkdownEditor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const unwrapped = unwrapEmptyCodeBlocks(view.state, { all: true });
      if (unwrapped) view.dispatch(unwrapped.setMeta("CHARCOAL_LINKS", true));
    });

    if (codeArea && codeArea.value !== loadedContent) {
      schedulePreviewSync(codeArea.value);
    }
  } catch (err) {
    console.error("Create editor error:", err);
    milkdownEditor = null;
  }
}

// Records markdown changes on the active note and schedules a debounced save. //
function updateNoteContent(markdown) {
  if (currentNoteId == null) return;

  const note = notes.find((n) => n.id == currentNoteId);
  if (!note || note.content === markdown) return;

  note.content = markdown;

  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(saveNoteToDB, 200);
}

// Copies preview markdown into the code pane without moving its scroll position. //
function setCodeSource(markdown) {
  if (!codeArea || codeArea.value === markdown) return;
  const scrollTop = codeArea.scrollTop;
  codeArea.value = markdown;
  codeArea.scrollTop = scrollTop;
}

// Cancels a preview update that has not run yet. //
function clearPreviewSync() {
  clearTimeout(previewSyncTimeout);
  previewSyncTimeout = null;
}

// Pushes markdown into the Milkdown preview immediately. //
function applyCodeToPreview(markdown) {
  if (!milkdownEditor) return;

  codeToPreviewDepth += 1;
  try {
    const scrollTop = textAreaMount ? textAreaMount.scrollTop : 0;
    milkdownEditor.action(replaceAll(markdown, true));
    if (textAreaMount) textAreaMount.scrollTop = scrollTop;
  } catch (err) {
    console.error("Preview sync error:", err);
  } finally {
    setTimeout(() => {
      codeToPreviewDepth = Math.max(0, codeToPreviewDepth - 1);
    }, 0);
  }
}

// Pushes the code pane's markdown into the Milkdown preview. //
function schedulePreviewSync(markdown) {
  const noteId = currentNoteId;
  clearPreviewSync();
  previewSyncTimeout = setTimeout(() => {
    if (noteId !== currentNoteId) return;
    applyCodeToPreview(markdown);
  }, 50);
}

// Shows either the markdown source or the rendered note, and highlights the active choice. //
function setEditorMode(mode) {
  editorMode = mode === "code" ? "code" : "preview";
  const showingCode = editorMode === "code";
  textDiv?.classList.toggle("show-code", showingCode);
  codeViewBtn?.classList.toggle("is-active", showingCode);
  previewViewBtn?.classList.toggle("is-active", !showingCode);
  codeViewBtn?.setAttribute("aria-pressed", showingCode ? "true" : "false");
  previewViewBtn?.setAttribute("aria-pressed", showingCode ? "false" : "true");
}

// Reads the formatted note back into the code pane, then shows the source. //
function showCodeView() {
  if (milkdownEditor && codeArea) {
    try {
      const markdown = milkdownEditor.action(getMarkdown());
      setCodeSource(markdown);
      updateNoteContent(markdown);
    } catch (err) {
      console.error("Read preview error:", err);
    }
  }
  setEditorMode("code");
  codeArea?.focus();
}

// Shows the rendered note, using the latest markdown from the code pane. //
function showPreviewView() {
  const markdown = codeArea ? codeArea.value : "";
  setEditorMode("preview");
  clearPreviewSync();
  applyCodeToPreview(markdown);
}

// Preview edits update the code pane. Code-pane edits are applied separately. //
function onEditorContentChange(markdown) {
  if (codeToPreviewDepth > 0) return;
  if (codeArea && document.activeElement === codeArea) return;

  setCodeSource(markdown);
  updateNoteContent(markdown);
}

// Reveals the guest-mode banner when notes are stored only for the current session. //
async function updateNotesModeBanner() {
  if (!guestBanner) return;
  try {
    const res = await apiFetch("/notes/mode");
    if (!res.ok) return;
    const { mode } = await res.json();
    guestBanner.classList.toggle("hidden", mode !== "guest");
  } catch {
    guestBanner.classList.add("hidden");
  }
}

/**
 * Fetches the user's notes from the backend. Opening the document as a local
 * file is rejected, since the API is only available through the HTTP server.
 */
async function loadNotes() {
  if (window.location.protocol === "file:") {
    console.error(
      "Open this app through the server, not as a file. Example: http://localhost:3000/notespage.html"
    );
    if (noNotesSpace) {
      noNotesSpace.textContent =
        "Open via the server: start Backend, then visit http://localhost:3000/ (not a file:// tab).";
      noNotesSpace.style.display = "flex";
    }
    return;
  }

  try {
    await updateNotesModeBanner();

    const res = await apiFetch("/notes");
    if (!res.ok) throw new Error("Failed to load notes");

    notes = await res.json();

    if (notes.length === 0) {
      currentNoteId = null;
      noteTitle.value = "";
      if (codeArea) codeArea.value = "";
      createEditor("");
      noNotesSpace.style.display = "flex";
      if (textDiv) textDiv.style.display = "none";
      showNotes();
    } else {
      openNote(notes[0]);
    }
  } catch (err) {
    console.error("Load notes error:", err);
    if (noNotesSpace) {
      noNotesSpace.textContent =
        "Could not load notes. Is the backend running on the same host/port? (e.g. http://localhost:3000/)";
      noNotesSpace.style.display = "flex";
    }
  }
}

loadNotes();

// Persists any pending edit before switching the active note.
async function flushPendingSave() {
  if (saveTimeout === null) return true;
  clearTimeout(saveTimeout);
  saveTimeout = null;
  return saveNoteToDB();
}

// Makes the given note the active document and (on narrow viewports) closes the drawer. //
async function openNote(activenote) {
  if (!(await flushPendingSave())) return;

  noNotesSpace.style.display = "none";
  if (textDiv) textDiv.style.display = "flex";
  setEditorMode(editorMode);

  currentNoteId = activenote.id;
  noteTitle.value = activenote.title || "";
  const normalized = normalizeNoteContent(activenote.content || "");
  if (codeArea) {
    codeArea.value = normalized;
    codeArea.scrollTop = 0;
  }
  if (normalized !== (activenote.content || "")) {
    activenote.content = normalized;
    saveNoteToDB();
  }
  createEditor(normalized);

  showNotes();
  if (mobileNotesQuery.matches) closeNotesDrawer();
}

/**
 * Sidebar label: prefer the explicit title, otherwise the first line of the
 * body, otherwise a numbered placeholder for an entirely empty note.
 */
function getNoteSidebarTitle(note) {
  const completeTitle = (note.title || "").trim();
  const firstlineTitle = (note.content || "").trim();

  if (completeTitle) {
    return limitChars(completeTitle, 25);
  }
  if (firstlineTitle) {
    return limitChars(firstlineTitle, 25);
  }

  let notesNum = 0;
  for (const n of notes) {
    const t = (n.title || "").trim();
    const c = (n.content || "").trim();
    if (!t && !c) {
      notesNum++;
      if (n.id == note.id) return `Note ${notesNum}`;
    }
  }
  return "Note";
}

// Rebuilds the sidebar list to reflect `notes` and highlights the open item. //
function showNotes(){
  noteList.innerHTML = "";

  notes.forEach(note => {
    const li = document.createElement("li");
    const title = getNoteSidebarTitle(note);

    const titleEl = document.createElement("div");
    titleEl.className = "note-title-list";
    titleEl.textContent = title;

    li.appendChild(titleEl);

    if (note.id == currentNoteId) {
      li.classList.add("note-selected");
    }

    li.onclick = async () => {
      await openNote(note);
    };

    noteList.appendChild(li);
  });
}

// Truncates a string to `maxLetters` characters and appends an ellipsis when needed. //
function limitChars(text, maxLetters) {
  if (text.length <= maxLetters) return text;
  return text.slice(0, maxLetters) + "...";
}

// Creates an empty note on the server and opens it in the editor. //
async function createNewNote() {
  try {
    if (!(await flushPendingSave())) return;
    const res = await apiFetch("/notes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        title: "",
        content: ""
      })
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || "Failed to create note");
    }

    const newNote = await res.json();

    notes.push(newNote);
    openNote(newNote);
  } catch (err) {
    console.error("Create note error:", err);
  }
}

// The plus control and the empty-state surface both create a new note.
if (plusBtn) {
  plusBtn.addEventListener("click", async () => {
    createNewNote();
    plusBtn?.blur();
  });
}

if (noNotesSpace) noNotesSpace.addEventListener("click", createNewNote);

// Reveals the deletion confirmation dialogue, provided a note is currently open. //
function showDeleteModal() {
  if (currentNoteId == null) return;
  deleteModal?.classList.remove("hidden");
}

// Hides the deletion confirmation dialogue. //
function hideDeleteModal() {
  deleteModal?.classList.add("hidden");
}

// Removes the active note via DELETE and either opens another note or the empty state. //
async function performDelete() {
  if (currentNoteId == null) return;

  const id = currentNoteId;

  try {
    if (!(await flushPendingSave())) return;
    const res = await apiFetch(`/notes/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || "Failed to delete note");
    }

    notes = notes.filter((n) => n.id != id);

    if (notes.length === 0) {
      currentNoteId = null;
      noteTitle.value = "";
      if (codeArea) codeArea.value = "";
      createEditor("");
      noNotesSpace.style.display = "flex";
      if (textDiv) textDiv.style.display = "none";
      showNotes();
    } else {
      openNote(notes[0]);
    }
  } catch (err) {
    console.error("Delete note error:", err);
  }
}

// Downloads the active note as a markdown file whose name is derived from the note title. //
function exportCurrentNote() {
  const note = notes.find((n) => n.id == currentNoteId);
  if (!note) return;

  const rawTitle = getNoteSidebarTitle(note);
  const safe = rawTitle.replace(/[/\\?%*:|"<>]/g, "_").slice(0, 80);
  const body = `${note.content || ""}`;
  const blob = new Blob([body], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${safe}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

// Deletion dialogue: confirm, cancel, overlay click, Escape, and Enter.
if (deleteBtn) deleteBtn.addEventListener("click", showDeleteModal);
if (deleteCancelBtn) deleteCancelBtn.addEventListener("click", hideDeleteModal);
if (deleteConfirmBtn) {
  deleteConfirmBtn.addEventListener("click", async () => {
    deleteConfirmBtn?.blur();
    await performDelete();
    hideDeleteModal();
    deleteConfirmBtn?.blur();
  });
}
if (deleteModal) {
  deleteModal.addEventListener("click", (e) => {
    if (e.target === deleteModal) hideDeleteModal();
  });
}
document.addEventListener("keydown", async (e) => {
  if (deleteModal && !deleteModal.classList.contains("hidden")) {
    if (e.key === "Escape") {
      hideDeleteModal();
      deleteBtn?.blur();
    }

    if (e.key === "Enter") {
      e.preventDefault();
      await performDelete();
      hideDeleteModal();
      deleteBtn?.blur();
    }
    return;
  }

  if (e.key === "Escape" && isNotesDrawerOpen()) {
    closeNotesDrawer();
  }
});
 
if (exportBtn) exportBtn.addEventListener("click", exportCurrentNote);

// True when the narrow-viewport drawer is open and overlays the note list above the editor. //
function isNotesDrawerOpen() {
  return layout?.classList.contains("notes-drawer-open");
}

function setNotesDrawerOpen(open) {
  layout?.classList.toggle("notes-drawer-open", open);
  notesListBtn?.setAttribute("aria-expanded", open ? "true" : "false");
}

function closeNotesDrawer() {
  setNotesDrawerOpen(false);
}

function toggleNotesDrawer() {
  setNotesDrawerOpen(!isNotesDrawerOpen());
}

// Drawer open/close on mobile; closed automatically when the viewport widens.
if (notesListBtn) notesListBtn.addEventListener("click", toggleNotesDrawer);
if (notesBackdrop) notesBackdrop.addEventListener("click", closeNotesDrawer);
if (notesDrawerCloseBtn) notesDrawerCloseBtn.addEventListener("click", closeNotesDrawer);

if (mobileNotesQuery.addEventListener) {
  mobileNotesQuery.addEventListener("change", (event) => {
    if (!event.matches) closeNotesDrawer();
  });
}

// Title edits are persisted with the same debounce interval as body edits.
noteTitle.addEventListener("input", () => {
  if (currentNoteId == null) return;

  const note = notes.find(n => n.id == currentNoteId);
  if (!note) return;

  note.title = noteTitle.value;

  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(saveNoteToDB, 200);
});

// Enter or ArrowDown from the title field moves into the surface that is currently open.
noteTitle.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== "ArrowDown") return;
  e.preventDefault();

  if (editorMode === "code") {
    if (!codeArea) return;
    codeArea.focus();
    codeArea.setSelectionRange(0, 0);
    return;
  }

  if (!milkdownEditor) return;
  milkdownEditor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const selection = TextSelection.atStart(view.state.doc);
    view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
    view.focus();
  });
});

// Code and Preview stay visible; the highlighted button is the open surface.
if (codeViewBtn) {
  codeViewBtn.addEventListener("click", () => {
    if (currentNoteId == null || editorMode === "code") return;
    showCodeView();
    codeViewBtn.blur();
  });
}

if (previewViewBtn) {
  previewViewBtn.addEventListener("click", () => {
    if (currentNoteId == null || editorMode === "preview") return;
    showPreviewView();
    previewViewBtn.blur();
  });
}

// Typing in the code pane updates the stored markdown and the preview.
if (codeArea) {
  codeArea.addEventListener("input", () => {
    updateNoteContent(codeArea.value);
    schedulePreviewSync(codeArea.value);
  });
}

// ArrowUp at the start of the code pane returns focus to the title.
// Backspace only deletes text.
if (codeArea) {
  codeArea.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp") return;
    if (codeArea.selectionStart !== 0 || codeArea.selectionEnd !== 0) return;
    e.preventDefault();
    noteTitle.focus();
  });
}

// True when the caret is at the start of the first block in the document,
// not merely when earlier blocks are empty (DOM toString skips those).
function isCursorAtStartOfEditor(state) {
  const { empty, from } = state.selection;
  if (!empty) return false;
  return from === TextSelection.atStart(state.doc).from;
}

// True when the cursor is in a heading block or ATX heading markup (#, ##, …).
function hasHeadingCommand(state) {
  const { $from } = state.selection;
  return (
    $from.parent.type.name === "heading" ||
    /^#{1,6}(\s|$)/.test($from.parent.textContent)
  );
}

// ArrowUp at the start of the first line returns focus to the title.
// Backspace only deletes text. Capture runs before Milkdown turns a heading into a paragraph.
textAreaMount.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowUp") return;
  if (!milkdownEditor) return;

  let leaveToTitle = false;
  milkdownEditor.action((ctx) => {
    const state = ctx.get(editorViewCtx).state;
    leaveToTitle = isCursorAtStartOfEditor(state) && !hasHeadingCommand(state);
  });

  if (!leaveToTitle) return;
  e.preventDefault();
  noteTitle.focus();
}, true);

// Persists the active note's title and content to the server via PUT. //
async function saveNoteToDB() {
  const note = notes.find(n => n.id == currentNoteId);
  if (!note) return true;

  clearTimeout(saveTimeout);
  saveTimeout = null;
  try {
    const res = await apiFetch(`/notes/${currentNoteId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: note.title,
        content: note.content
      })
    });

    if (!res.ok) throw new Error("Save failed");

    showNotes();
    return true;
  } catch (err) {
    console.error("Save error:", err);
    return false;
  }
}
