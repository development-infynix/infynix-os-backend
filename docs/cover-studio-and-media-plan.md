# Cover studio and Media base

> **Status: steps 1 and 2 are built, and step 4 except typing on a Content page** (2 Jan 2027). Step 3 is planned. Replaces "no free-drag canvas" in
> [proposals-and-quotes-plan.md](proposals-and-quotes-plan.md) §0, **for the cover only**.
> What exists today is in [proposals-module.md](proposals-module.md).

## 0. Decisions

Asked for by the owner:

| # | Decision |
|---|---|
| D1 | The **cover is a designer canvas**: move and resize blocks on the page, fonts and sizes, images, overlays. |
| D2 | **Content stays structured**, and the two stay clearly different. |
| D3 | Uploads are saved in **Media**, in folders: **Proposals**, **Quotes**, **Organisation**. |
| D4 | **Media is the studio's third tab** (Cover, Content, Media), with **+ Upload** at its bottom. It was a drawer first; that covered the page, so nothing could be dragged from it. |
| D5 | This builds only Media's base. The full Media module comes after Proposals & Quotes. |
| D6 | Who sees which images is decided **later**. Until then everyone who can create documents sees them all. The rule lives in one function, `visibleTo` in `src/media/media.repository.ts`. |
| D7 | **Proposals first.** Images on quotes are discussed later; the Quotes folder exists but nothing uploads to it yet. |
| D9 | **A new proposal has no cover.** **Create cover** adds a blank white page, listed as **Cover**; opening it (or clicking the page) changes its background colour only, or deletes it. Everything else on the cover is a block (images too). Changed 2 Jan 2027: it used to start with a logo, title and colour panel. |
| D10 | **Images are only uploaded in the Media tab.** An empty image block shows a **+** that opens it. |
| D8 | The studio keeps its current layout and follows `frontend/DESIGN.md`. |
| D11 | **The design tabs hold only what's on the page.** Font, size and alignment belong to each text (cover blocks and Content blocks, `block.font`). Signature and Seal are blocks on the cover, and **Signature** is a Content block; each picks from Organisation, one of each per document. Title, customer, GST state, valid until and accent colour are in **More › Details and history**. |

## 1. Cover and Content

| | Cover | Content |
|---|---|---|
| Layout | Free: anything anywhere, overlapping, layered | Blocks stack in order and never overlap |
| Resize on the page | Any block, from its handles | Images (height) |
| Text | Any font, size, colour, alignment | A size (60–200%) per block, alignment for plain text, one font for all pages |
| Move | Drag anywhere, with guides | Drag up or down to reorder |
| Why | One page that has to impress | Text and prices grow, so the layout has to move with them |

## 2. The cover

### Blocks
`design.canvas = { background, elements[] }`, at most 60 elements, back to front. Checked by `canvasSchema` in
`src/proposals/document.schema.ts`; the frontend's types mirror it in `lib/proposals.ts`.

- **All:** `id, x, y, w, h` (mm), `opacity, locked, hidden`. One may hang off the edge (it's cut off), but
  5 mm stays on the page so it can't be lost.
- **Text:** `text` or `field`, `font, size` (6–200 pt), `bold, italic, uppercase, align, color, lineHeight,
  spacing`. As high as its words.
- **Image:** `source` is `media` (with a `key`) or `logo` (always the current logo); `fit`, `radius`.
- **Shape:** `rect` or `ellipse`, with a colour and `radius`. With opacity it's an overlay; a thin one is a line.
- **Background:** a colour or an image, plus an overlay colour with a strength, even or fading in from the top.

A colour is a hex value, `accent` (follows the document's) or `onAccent` (white or ink, whichever reads on it).

### Live fields
A text's `field` can be `title, customer, number, date, validUntil` or `company`. It shows the document's own
value, so the cover, breadcrumb and list never disagree. Typing in the title changes the document's title; the
customer and valid-until date are changed in the block's settings; the rest can only be styled. Deleting the
block never changes the document.

### Editing
- Click selects, double-click types, drag moves. Snaps to the margins, centre and other blocks; **Alt** turns
  that off.
- Handles: an image's corners keep its shape (**Shift** frees them), its sides crop. A text's corners scale the
  letters, its sides set the width.
- Arrow keys 1 mm, with Shift 5 mm; Enter types; Delete; Ctrl+D; Escape cancels a drag.
- One drag is one undo step and one save.
- **Right-click** a block for its size, colour, bold, italic, alignment, order, lock, hide, duplicate and delete.
  The Cover tab lists the blocks front to back, each opening all its settings, so a mouse is never required.
- On the Cover tab only the cover is shown; the other pages come back with Content.
- **Phones:** all of Proposals & Quotes is off, as in Pipeline (`DesktopOnly` in the section's route).
- The starting colour panel is locked, so dragging the words on it doesn't move it.

### Fonts
Figtree, Montserrat, Space Grotesk, Oswald, Playfair Display, Lora, Cormorant Garamond and Caveat, hosted by us
(`document/fonts.css`), each downloaded only when used.

### Layouts (step 3, not built)
Ready-made covers that keep the words and the image and replace the layout.

### Existing documents
- **Drafts** without a canvas get one when they're read (`withCanvas` in `src/proposals/cover-canvas.ts`), with
  their own words, colour and image.
- **Sent versions** never change: without a `canvas` they use `FixedCover`.
- **Deploy the backend first:** an older one drops `canvas` when it saves.

## 3. Content on the page
- Drag a block by its grip to reorder it or move it to another page.
- Drag an image's bottom edge to change its height. Drop an image from Media between blocks, or on an image.
- A block's settings and its right-click menu set its text size (`scale`, percent) and, for plain text, `align`.
- Not built: typing on the page. Clicking a block opens its fields.
- Too long for A4 still blocks Print and Mark as sent.

## 4. Media base

### Table `media_files`
`id, tenant_id, folder, name, file_key (unique), thumb_key, size, content_type, width, height, uploaded_by,
created_at, archived_at`. RLS like every other table.

- `folder` is `proposals`, `quotes` or `organisation`, set by where the upload happens. It's a **label, not
  the storage path**, so the full module can move files or add folders without breaking documents.
- New files go to `tenants/<id>/media/<uuid>`. Existing files stay where they are.
- **Backfill:** logos, seals and signatures into Organisation; images used by drafts and sent versions into
  Proposals.

### Rules
- **A document may only use a file listed in Media for its own company.** This replaces today's check on the
  path, which also keeps other modules' private files (daily reports) out of documents.
- **Seals and signatures:** recorded in the Organisation folder by a trigger, but not returned by the API yet
  and never usable as plain images. Documents still pick them in Sign-off, so a signature can't be pasted just anywhere.
- **Organisation** stays the only place to change the logo, seals and signatures.
- **Nothing in use is deleted.** Removing archives the file: gone from the drawer, still in its documents.
- Uploading needs `proposals.create`. The `media` menu permission is for the Media page only.

### Uploads
- PNG, JPEG or WebP, several at once, with progress and a reason for each one refused.
- The browser shrinks photos to 2,480 px wide (A4 at 300 dpi) before uploading, so a 10 MB phone photo works
  and the PDF stays small. It also makes a 400 px thumbnail, so the drawer loads quickly.

### Media tab
- Click an image to fill the selected image block, or add a new one; or drag it onto the page. Its three dots
  have **Add to page** and **Delete**.
- Search, a folder button (All, Proposals, Organisation), 24 at a time, **+ Upload** at the bottom (or drop files).
- The **+** on an empty image block, and **Choose from Media** in settings, open this tab for that image and
  go back once one is chosen.

### API
| Method | Path | Needs |
|---|---|---|
| GET | `/media?folder&q&page` | `proposals.create` or `media` |
| POST | `/media?folder&width&height` (multipart `file`, optional `thumb`) | `proposals.create` |
| PATCH | `/media/:id/archive` `{archived}` | the uploader or the Owner |

`POST /proposals/images` still works, and lists its file in Media, for pages opened before the update.

## 5. Build order
1. **Media base:** migration and backfill, API, drawer, organisation uploads listed.
2. **Cover canvas:** model and validation, renderer and print, select, move, resize, text, images, background
   and overlay, layers, fonts.
3. **Templates.**
4. **Content on the page:** typing in place, image resize, drag to reorder, text sizes.

Each step works on its own and can go live by itself.

## 6. Tests
- Another company's file, a report's file, or a seal used as a plain image is refused.
- The backfill is complete and safe to run on real data.
- Sent versions look identical before and after.
- Print matches the canvas: positions, fonts, overlay.
- Keyboard-only editing, and phone widths.

## 7. Not now
Rotation, selecting several elements, grouping, stock photos, background removal, video, fonts uploaded by the
company, saving your own templates, moving files between folders, and storage limits.
