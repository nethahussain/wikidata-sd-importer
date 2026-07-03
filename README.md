# SD Importer

A one-click tool to import **short descriptions** from **Wikidata** into **English Wikipedia**, working through one category at a time. Built for Kerala- and medicine-related work, but it works on any category.

> **Try it now** (English Wikipedia, logged in): add this one line to your [`Special:MyPage/common.js`](https://en.wikipedia.org/wiki/Special:MyPage/common.js), save, and hard-refresh — an **SD Importer** link appears in your Tools menu.
>
> ```javascript
> mw.loader.load('//en.wikipedia.org/w/index.php?title=User:Netha_Hussain/sd-importer.js&action=raw&ctype=text/javascript');
> ```
>
> Full documentation lives on-wiki at **[User:Netha Hussain/sd-importer](https://en.wikipedia.org/wiki/User:Netha_Hussain/sd-importer)**. The sections below are for anyone who wants to host their own copy.

## What it does

1. You pick a **category** (with autocomplete).
2. It lists every article in that category (namespace 0) that has **no local `{{Short description}}`** but **does have an English description on Wikidata**.
3. For each, it shows the Wikidata description in an **editable box** (first letter capitalised to match [WP:SDFORMAT](https://en.wikipedia.org/wiki/Wikipedia:Short_description), with the untouched Wikidata text shown underneath).
4. Click **Import** to add `{{Short description|…}}` to the top of the article — or edit the text first, or **Skip**, or **Import all shown** in one go.

### Why it's detected in two steps

English Wikipedia's API does **not** return Wikidata "central" descriptions as a fallback, so the tool can't just ask "does this article have a description?". Instead it:

- asks enwiki which members lack a local `{{Short description}}` but have a linked Wikidata item (`wikibase_item`), then
- asks **wikidata.org** directly for those items' English descriptions.

Only articles that clear both checks appear in the list.

## Install (English Wikipedia, while logged in)

Editing has to run *on* Wikipedia so it can use your login session — so this is a user script, not a standalone web page.

**Recommended — as a subpage:**

1. Create the page **`User:YOUR-USERNAME/sd-importer.js`** and paste in the entire contents of [`sd-importer.js`](sd-importer.js). Save.
2. Open **`User:YOUR-USERNAME/common.js`** (or `Special:MyPage/common.js`) and add this line:

   ```javascript
   mw.loader.load('/w/index.php?title=User:YOUR-USERNAME/sd-importer.js&action=raw&ctype=text/javascript');
   ```

3. Save, then hard-refresh (⌘⇧R / Ctrl‑F5).

**Or the quick way:** paste the whole of `sd-importer.js` directly into `Special:MyPage/common.js` and save.

> The edit summary links to `User:YOUR-USERNAME/sd-importer`, which matches the recommended page name above. The `YOUR-USERNAME` in the summary is filled in automatically from your login.

## Use

- Open any Wikipedia page. In the sidebar **Tools** menu, click **SD Importer**.
- Type a category (e.g. *Hospitals in Kerala*, *Infectious diseases*) or click a preset chip. Recently used categories are remembered.
- Choose a **sub-categories** depth (none / 1 / 2 / 3 levels) to also crawl articles from sub-categories. Deep crawls are cycle-safe and capped (150 categories, 5,000 articles); the status line shows live progress.
- **Hover over an article title** to see the first sentences of its lead section in a floating box — handy for judging whether the Wikidata description actually fits.
- Review each description, then **Import** / **Skip** / **Import all shown** — or just edit the text box and press **Enter** to import that row.

## Good practice / notes

- **Always read the description before importing.** Wikidata descriptions can be too generic or wrong (you'll see things like *"hospital"* or *"building in India"*). Edit the box to something useful before clicking Import.
- Short descriptions should follow [WP:SDFORMAT](https://en.wikipedia.org/wiki/Wikipedia:Short_description): start with a capital, no leading *A/An/The*, no full stop, ~40 characters where possible.
- The tool won't overwrite anything: at import time it re-checks the wikitext and **skips** any article that already contains a `{{Short description}}` (including `{{Short description|none}}`) or is a redirect.
- Bulk import pauses ~0.8 s between edits to be gentle on the API. For large batches, consider marking the edits as your own review rather than firing hundreds blindly.
- Scope limits: articles only (namespace 0), sub-categories up to 3 levels deep, up to 5,000 articles / 150 categories per run (change `MAX_MEMBERS` / `MAX_CATS` in the script to adjust).

## Licence

CC0 / public domain. Reuse and adapt freely.
