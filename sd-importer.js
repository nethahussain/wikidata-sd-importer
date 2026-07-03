/**
 * SD Importer — import Wikidata short descriptions into English Wikipedia by category.
 *
 * Pick a category; the tool lists members that have NO local {{Short description}}
 * but DO have an English description on Wikidata, shows that description (editable),
 * and lets you add it to the article in one click.
 *
 * Built for work on Kerala- and medicine-related articles, but works on any category.
 *
 * Install: see README. Add a "SD Importer" link to your Tools/toolbox menu.
 *
 * Author: (your user). Licence: CC0 / public domain — reuse freely.
 */
/* global mw, $ */
(function () {
	'use strict';

	// This tool assumes English Wikipedia (edit summary, capitalisation, "en" Wikidata
	// descriptions). Bail quietly elsewhere. Remove this line to try it on another wiki.
	if (mw.config.get('wgDBname') !== 'enwiki') { return; }

	var MODULES = ['mediawiki.api', 'mediawiki.ForeignApi', 'mediawiki.util'];
	var MAX_MEMBERS = 5000;          // safety cap on how many category members we pull
	var MAX_CATS = 150;              // safety cap on how many categories a deep crawl may visit
	var CHUNK = 50;                  // API titles/ids per request
	var PREVIEW_DELAY = 250;         // ms of hover before the lead-section preview loads

	var api, wdApi;
	var $panel = null;               // lazily-built overlay
	var candidates = [];             // current result set
	var $preview = null;             // floating lead-section preview box
	var previewTimer = null;
	var previewTitle = null;         // title the preview box currently belongs to
	var previewCache = Object.create(null);

	mw.loader.using(MODULES).then(function () {
		api = new mw.Api();
		wdApi = new mw.ForeignApi('https://www.wikidata.org/w/api.php', { anonymous: true });
		injectStyles();
		var link = mw.util.addPortletLink(
			'p-tb', '#', 'SD Importer', 't-sd-importer',
			'Import short descriptions from Wikidata by category'
		);
		if (link) {
			link.addEventListener('click', function (e) { e.preventDefault(); openPanel(); });
		}
	});

	/* ------------------------------------------------------------------ *
	 * UI shell
	 * ------------------------------------------------------------------ */

	function openPanel() {
		if ($panel) { $panel.style.display = 'flex'; return; }
		$panel = el('div', 'sdi-overlay');
		$panel.innerHTML =
			'<div class="sdi-modal">' +
				'<div class="sdi-header">' +
					'<span class="sdi-title">Short Description Importer</span>' +
					'<span class="sdi-sub">Wikidata &rarr; English Wikipedia</span>' +
					'<button class="sdi-close" title="Close">&times;</button>' +
				'</div>' +
				'<div class="sdi-controls">' +
					'<label class="sdi-field">Category' +
						'<input class="sdi-cat" type="text" list="sdi-cat-list" ' +
							'placeholder="e.g. Hospitals in Kerala" autocomplete="off">' +
						'<datalist id="sdi-cat-list"></datalist>' +
					'</label>' +
					'<label class="sdi-inline">sub-categories: <select class="sdi-depth">' +
					'<option value="0" selected>none</option>' +
					'<option value="1">1 level</option>' +
					'<option value="2">2 levels</option>' +
					'<option value="3">3 levels</option>' +
				'</select></label>' +
					'<label class="sdi-inline"><input type="checkbox" class="sdi-capfirst" checked> capitalise first letter</label>' +
					'<button class="sdi-fetch">Find articles</button>' +
				'</div>' +
				'<div class="sdi-presets"></div>' +
				'<div class="sdi-status"></div>' +
				'<div class="sdi-bulk" style="display:none">' +
					'<button class="sdi-import-all">Import all shown (as edited)</button>' +
					'<span class="sdi-bulk-note"></span>' +
				'</div>' +
				'<div class="sdi-results"></div>' +
			'</div>';
		document.body.appendChild($panel);

		q('.sdi-close').addEventListener('click', function () { $panel.style.display = 'none'; hidePreview(); });
		$panel.addEventListener('click', function (e) { if (e.target === $panel) { $panel.style.display = 'none'; hidePreview(); } });
		q('.sdi-fetch').addEventListener('click', onFetch);
		q('.sdi-cat').addEventListener('keydown', function (e) { if (e.key === 'Enter') { onFetch(); } });
		q('.sdi-cat').addEventListener('input', debounce(onCatType, 200));
		q('.sdi-import-all').addEventListener('click', onImportAll);

		renderPresets();
		q('.sdi-cat').focus();
	}

	function renderPresets() {
		var recent = getRecentCats();
		var suggested = ['Hospitals in Kerala', 'Medical colleges in Kerala', 'Rivers of Kerala',
			'People from Kerala', 'Infectious diseases', 'Medical treatments'];
		var chips = [];
		recent.forEach(function (c) { chips.push({ label: '↻ ' + c, cat: c }); });
		suggested.forEach(function (c) { chips.push({ label: c, cat: c }); });
		var box = q('.sdi-presets');
		box.innerHTML = '';
		chips.slice(0, 10).forEach(function (c) {
			var b = el('button', 'sdi-chip');
			b.textContent = c.label;
			b.addEventListener('click', function () { q('.sdi-cat').value = c.cat; onFetch(); });
			box.appendChild(b);
		});
	}

	/* ------------------------------------------------------------------ *
	 * Category autocomplete
	 * ------------------------------------------------------------------ */

	function onCatType() {
		var term = q('.sdi-cat').value.trim();
		if (term.length < 2) { return; }
		api.get({
			action: 'query', list: 'prefixsearch',
			pssearch: term, psnamespace: 14, pslimit: 10, format: 'json'
		}).then(function (d) {
			var list = q('#sdi-cat-list');
			list.innerHTML = '';
			(d.query && d.query.prefixsearch || []).forEach(function (p) {
				var o = document.createElement('option');
				o.value = stripCatPrefix(p.title);
				list.appendChild(o);
			});
		});
	}

	/* ------------------------------------------------------------------ *
	 * Main workflow
	 * ------------------------------------------------------------------ */

	function onFetch() {
		var raw = q('.sdi-cat').value.trim();
		if (!raw) { return; }
		var cat = catNamespace() + ':' + stripCatPrefix(raw);
		pushRecentCat(stripCatPrefix(raw));
		renderPresets();

		candidates = [];
		q('.sdi-results').innerHTML = '';
		q('.sdi-bulk').style.display = 'none';
		var depth = parseInt(q('.sdi-depth').value, 10) || 0;
		setStatus('Fetching members of ' + link(cat) + ' …', 'busy');

		getMembers(cat, depth, function (cats, arts) {
			setStatus('Scanning ' + link(cat) + ': ' + cats + ' categor' + (cats === 1 ? 'y' : 'ies') +
				' visited, ' + arts + ' articles collected …', 'busy');
		}).then(function (titles) {
			if (!titles.length) {
				setStatus('No articles found in that category (namespace 0). Check the spelling.', 'warn');
				return;
			}
			setStatus('Found ' + titles.length + ' articles. Checking which lack a short description …', 'busy');
			return findMissingLocal(titles);
		}).then(function (missing) {
			if (!missing) { return; }
			if (!missing.length) {
				setStatus('Good news: every article here already has a local short description.', 'ok');
				return;
			}
			setStatus('Looking up Wikidata descriptions for ' + missing.length + ' articles …', 'busy');
			return attachWikidata(missing);
		}).then(function (withWd) {
			if (!withWd) { return; }
			candidates = withWd.filter(function (c) { return c.wd; });
			renderResults();
			if (!candidates.length) {
				setStatus('These articles lack a short description, but none of them have a Wikidata ' +
					'description to import either. Nothing to do here.', 'warn');
			} else {
				setStatus(candidates.length + ' article' + (candidates.length === 1 ? '' : 's') +
					' can get a short description from Wikidata.', 'ok');
				q('.sdi-bulk').style.display = 'block';
			}
		}).catch(function (err) {
			setStatus('Error: ' + describeErr(err), 'warn');
		});
	}

	// Get article (ns 0) members of a category tree, down to `depth` levels of
	// sub-categories (0 = the category itself only). Crawls breadth-first with cycle
	// protection, capped at MAX_CATS categories / MAX_MEMBERS articles; each level's
	// categories are fetched a few at a time in parallel so deep trees stay quick.
	function getMembers(cat, depth, onProgress) {
		var seen = Object.create(null);      // article titles already collected
		var seenCats = Object.create(null);  // categories already visited (cycle guard)
		var out = [];
		var catCount = 0;
		seenCats[cat] = true;

		function pull(title, ns) {
			var acc = [];
			function step(cont) {
				var p = {
					action: 'query', list: 'categorymembers', cmtitle: title,
					cmnamespace: ns, cmlimit: 'max', cmtype: (ns === 14 ? 'subcat' : 'page'),
					format: 'json'
				};
				if (cont) { p.cmcontinue = cont; }
				return api.get(p).then(function (d) {
					(d.query && d.query.categorymembers || []).forEach(function (m) { acc.push(m.title); });
					if (d.continue && d.continue.cmcontinue && out.length + acc.length < MAX_MEMBERS) {
						return step(d.continue.cmcontinue);
					}
				});
			}
			return step().then(function () { return acc; });
		}

		function addAll(arts) {
			arts.forEach(function (t) {
				if (!seen[t] && out.length < MAX_MEMBERS) { seen[t] = true; out.push(t); }
			});
		}

		// Run fn over items, at most `size` in flight at a time; resolves to all results.
		function inBatches(items, size, fn) {
			var results = [];
			return sequential(chunk(items, size).map(function (grp) {
				return function () {
					return Promise.all(grp.map(fn)).then(function (rs) {
						rs.forEach(function (r) { results.push(r); });
					});
				};
			})).then(function () { return results; });
		}

		function crawl(cats, level) {
			catCount += cats.length;
			return inBatches(cats, 4, function (c) {
				return out.length >= MAX_MEMBERS ? Promise.resolve([]) : pull(c, 0);
			}).then(function (articleLists) {
				articleLists.forEach(addAll);
				if (onProgress) { onProgress(catCount, out.length); }
				if (level >= depth || out.length >= MAX_MEMBERS || catCount >= MAX_CATS) { return; }
				return inBatches(cats, 4, function (c) { return pull(c, 14); }).then(function (subLists) {
					var next = [];
					subLists.forEach(function (subs) {
						(subs || []).forEach(function (s) {
							if (!seenCats[s] && catCount + next.length < MAX_CATS) {
								seenCats[s] = true;
								next.push(s);
							}
						});
					});
					if (next.length) { return crawl(next, level + 1); }
				});
			});
		}

		return crawl([cat], 0).then(function () { return out; });
	}

	// Of the given titles, return those with NO local short description but WITH a Wikidata item.
	// -> [{ title, qid }]
	function findMissingLocal(titles) {
		var result = [];
		var jobs = chunk(titles, CHUNK).map(function (grp) {
			return function () {
				return api.get({
					action: 'query', prop: 'pageprops|description',
					titles: grp.join('|'),
					ppprop: 'wikibase_item|wikibase-shortdesc',
					formatversion: 2, format: 'json'
				}).then(function (d) {
					(d.query && d.query.pages || []).forEach(function (p) {
						if (p.missing) { return; }
						var pp = p.pageprops || {};
						var hasLocal = (pp['wikibase-shortdesc'] !== undefined) ||
							(p.descriptionsource === 'local');
						if (hasLocal) { return; }
						if (!pp.wikibase_item) { return; } // nothing on Wikidata to fetch
						result.push({ title: p.title, qid: pp.wikibase_item });
					});
				});
			};
		});
		return sequential(jobs).then(function () { return result; });
	}

	// Attach the English Wikidata description to each {title,qid}. -> adds .wd (string|null)
	function attachWikidata(items) {
		var byQid = Object.create(null);
		items.forEach(function (it) { byQid[it.qid] = it; });
		var qids = items.map(function (it) { return it.qid; });
		var jobs = chunk(qids, CHUNK).map(function (grp) {
			return function () {
				return wdApi.get({
					action: 'wbgetentities', ids: grp.join('|'),
					props: 'descriptions', languages: 'en', format: 'json'
				}).then(function (d) {
					var ents = d.entities || {};
					Object.keys(ents).forEach(function (qid) {
						var e = ents[qid];
						var desc = e.descriptions && e.descriptions.en && e.descriptions.en.value;
						if (byQid[qid]) { byQid[qid].wd = desc || null; }
					});
				});
			};
		});
		return sequential(jobs).then(function () { return items; });
	}

	/* ------------------------------------------------------------------ *
	 * Results rendering
	 * ------------------------------------------------------------------ */

	function renderResults() {
		var box = q('.sdi-results');
		box.innerHTML = '';
		if (!candidates.length) { return; }
		candidates.sort(function (a, b) { return a.title.localeCompare(b.title); });
		candidates.forEach(function (c, i) { box.appendChild(rowFor(c, i)); });
		updateBulkNote();
	}

	function rowFor(c, i) {
		var suggested = q('.sdi-capfirst') && q('.sdi-capfirst').checked ? capFirst(c.wd) : c.wd;
		var row = el('div', 'sdi-row');
		row.dataset.i = i;

		var left = el('div', 'sdi-cell-title');
		left.innerHTML =
			'<a href="' + mw.util.getUrl(c.title) + '" target="_blank" rel="noopener">' + esc(c.title) + '</a>' +
			' <a class="sdi-wd" href="https://www.wikidata.org/wiki/' + c.qid + '" target="_blank" ' +
				'rel="noopener" title="Wikidata item">' + c.qid + '</a>';
		attachPreview(left.querySelector('a'), c.title);

		var mid = el('div', 'sdi-cell-input');
		var input = el('input', 'sdi-sd');
		input.type = 'text';
		input.value = suggested;
		var count = el('span', 'sdi-count');
		var orig = el('div', 'sdi-orig');
		orig.textContent = 'Wikidata: ' + c.wd;
		input.addEventListener('input', function () { updCount(input, count); });
		mid.appendChild(input);
		mid.appendChild(count);
		mid.appendChild(orig);
		updCount(input, count);

		var right = el('div', 'sdi-cell-actions');
		var imp = el('button', 'sdi-import');
		imp.textContent = 'Import';
		imp.addEventListener('click', function () { importOne(c, input.value.trim(), row, imp); });
		// Enter in the description box = click Import
		input.title = 'Press Enter to import';
		input.addEventListener('keydown', function (e) {
			if (e.key === 'Enter') { e.preventDefault(); importOne(c, input.value.trim(), row, imp); }
		});
		var skip = el('button', 'sdi-skip');
		skip.textContent = 'Skip';
		skip.addEventListener('click', function () { dropRow(row); });
		right.appendChild(imp);
		right.appendChild(skip);

		row.appendChild(left);
		row.appendChild(mid);
		row.appendChild(right);
		return row;
	}

	function importOne(c, sd, row, btn) {
		if (!sd) { flashRow(row, 'warn', 'Empty — nothing to add.'); return; }
		btn.disabled = true;
		btn.textContent = '…';
		return editArticle(c.title, sd).then(function () {
			flashRow(row, 'ok', '✓ Added: "' + sd + '"');
			setTimeout(function () { dropRow(row); }, 1200);
		}).catch(function (err) {
			btn.disabled = false;
			btn.textContent = 'Import';
			flashRow(row, 'warn', describeErr(err));
		});
	}

	// Fetch current wikitext, guard, then prepend {{Short description|sd}}.
	function editArticle(title, sd) {
		return api.get({
			action: 'query', prop: 'revisions', titles: title,
			rvprop: 'content|timestamp', rvslots: 'main',
			formatversion: 2, curtimestamp: 1, format: 'json'
		}).then(function (d) {
			var page = d.query.pages[0];
			if (!page || page.missing) { throw new Error('page not found'); }
			var rev = page.revisions[0];
			var content = rev.slots.main.content;
			if (/^\s*#\s*redirect/i.test(content)) { throw new Error('this is a redirect — skipped'); }
			if (/\{\{\s*short desc/i.test(content)) { throw new Error('already has a short description — skipped'); }
			var newText = '{{Short description|' + sd + '}}\n' + content;
			return api.postWithEditToken({
				action: 'edit', title: title, text: newText,
				summary: editSummary(sd),
				basetimestamp: rev.timestamp, starttimestamp: d.curtimestamp,
				nocreate: 1, formatversion: 2, format: 'json'
			});
		}).then(function (r) {
			if (r && r.edit && r.edit.result === 'Success') { return r; }
			throw new Error((r && r.edit && r.edit.info) || 'edit did not succeed');
		});
	}

	function editSummary(sd) {
		return 'Add short description "' + sd + '", imported from Wikidata ' +
			'([[User:' + mw.config.get('wgUserName') + '/sd-importer|SD Importer]])';
	}

	/* ------------------------------------------------------------------ *
	 * Lead-section hover preview
	 * ------------------------------------------------------------------ */

	function attachPreview(a, title) {
		if (!a) { return; }
		a.addEventListener('mouseenter', function () {
			clearTimeout(previewTimer);
			previewTimer = setTimeout(function () { showPreview(a, title); }, PREVIEW_DELAY);
		});
		a.addEventListener('mouseleave', function () {
			clearTimeout(previewTimer);
			hidePreview();
		});
	}

	function showPreview(anchor, title) {
		if (!$preview) {
			$preview = el('div', 'sdi-preview');
			document.body.appendChild($preview);
		}
		previewTitle = title;
		var r = anchor.getBoundingClientRect();
		$preview.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 428)) + 'px';
		$preview.style.top = (r.bottom + 6) + 'px';
		$preview.style.display = 'block';
		if (previewCache[title] !== undefined) {
			$preview.textContent = previewCache[title] || '(no lead text found)';
			return;
		}
		$preview.textContent = 'Loading preview …';
		api.get({
			action: 'query', prop: 'extracts', exintro: 1, explaintext: 1,
			exsentences: 3, titles: title, formatversion: 2, format: 'json'
		}).then(function (d) {
			var pg = d.query && d.query.pages && d.query.pages[0];
			var text = (pg && pg.extract) || '';
			if (text.length > 500) { text = text.slice(0, 500) + '…'; }
			previewCache[title] = text;
			if (previewTitle === title && $preview.style.display === 'block') {
				$preview.textContent = text || '(no lead text found)';
			}
		}).catch(function () {
			previewCache[title] = '';
			if (previewTitle === title && $preview.style.display === 'block') {
				$preview.textContent = '(preview unavailable)';
			}
		});
	}

	function hidePreview() {
		previewTitle = null;
		if ($preview) { $preview.style.display = 'none'; }
	}

	/* ------------------------------------------------------------------ *
	 * Bulk import
	 * ------------------------------------------------------------------ */

	function onImportAll() {
		var rows = Array.prototype.slice.call($panel.querySelectorAll('.sdi-row'));
		if (!rows.length) { return; }
		if (!window.confirm('Import short descriptions for all ' + rows.length +
			' articles shown, using the text in each box?')) { return; }
		var btn = q('.sdi-import-all');
		btn.disabled = true;
		var idx = 0, okN = 0, failN = 0;
		(function next() {
			if (idx >= rows.length) {
				btn.disabled = false;
				setStatus('Bulk import finished: ' + okN + ' added, ' + failN + ' skipped/failed.', 'ok');
				return;
			}
			var row = rows[idx++];
			var c = candidates[parseInt(row.dataset.i, 10)];
			var input = row.querySelector('.sdi-sd');
			if (!c || !input) { return setTimeout(next, 0); }
			updateBulkNote('Importing ' + idx + ' of ' + rows.length + ' …');
			editArticle(c.title, input.value.trim()).then(function () {
				okN++; flashRow(row, 'ok', '✓ Added');
			}).catch(function (err) {
				failN++; flashRow(row, 'warn', describeErr(err));
			}).then(function () {
				setTimeout(next, 800); // be gentle on the edit API
			});
		})();
	}

	function updateBulkNote(msg) {
		var note = q('.sdi-bulk-note');
		if (!note) { return; }
		note.textContent = msg || (candidates.length + ' article(s) queued. Edit any box before importing.');
	}

	/* ------------------------------------------------------------------ *
	 * Small helpers
	 * ------------------------------------------------------------------ */

	function dropRow(row) {
		// Remove from the DOM only; the candidates[] array keeps its indices so that
		// each remaining row's dataset.i still points at the right candidate.
		if (row.parentNode) { row.parentNode.removeChild(row); }
		hidePreview(); // mouseleave never fires for a removed element
	}

	function flashRow(row, kind, msg) {
		row.className = 'sdi-row sdi-' + kind;
		var actions = row.querySelector('.sdi-cell-actions');
		var m = row.querySelector('.sdi-msg') || el('div', 'sdi-msg');
		m.textContent = msg;
		if (!row.querySelector('.sdi-msg')) { actions.appendChild(m); }
	}

	function updCount(input, count) {
		var n = input.value.trim().length;
		count.textContent = n;
		count.className = 'sdi-count' + (n > 100 ? ' sdi-count-warn' : '');
	}

	function setStatus(html, kind) {
		var s = q('.sdi-status');
		s.className = 'sdi-status' + (kind ? ' sdi-' + kind : '');
		s.innerHTML = html;
	}

	function catNamespace() {
		var ns = mw.config.get('wgFormattedNamespaces');
		return (ns && ns[14]) || 'Category';
	}
	function stripCatPrefix(s) { return s.replace(/^\s*category\s*:\s*/i, '').trim(); }
	function link(title) {
		return '<a href="' + mw.util.getUrl(title) + '" target="_blank" rel="noopener">' + esc(title) + '</a>';
	}
	function capFirst(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

	function getRecentCats() {
		try { return JSON.parse(localStorage.getItem('sdi-recent') || '[]'); } catch (e) { return []; }
	}
	function pushRecentCat(c) {
		var list = getRecentCats().filter(function (x) { return x !== c; });
		list.unshift(c);
		try { localStorage.setItem('sdi-recent', JSON.stringify(list.slice(0, 6))); } catch (e) {}
	}

	function chunk(arr, n) {
		var out = [];
		for (var i = 0; i < arr.length; i += n) { out.push(arr.slice(i, i + n)); }
		return out;
	}
	function sequential(fns) {
		return fns.reduce(function (p, fn) { return p.then(fn); }, Promise.resolve());
	}
	function debounce(fn, ms) {
		var t;
		return function () { clearTimeout(t); var a = arguments, self = this; t = setTimeout(function () { fn.apply(self, a); }, ms); };
	}
	function describeErr(err) {
		if (!err) { return 'unknown error'; }
		if (typeof err === 'string') { return err; }
		if (err.message) { return err.message; }
		return JSON.stringify(err);
	}
	function esc(s) {
		return String(s).replace(/[&<>"]/g, function (c) {
			return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
		});
	}
	function el(tag, cls) { var e = document.createElement(tag); if (cls) { e.className = cls; } return e; }
	function q(sel) { return $panel.querySelector(sel); }

	/* ------------------------------------------------------------------ *
	 * Styles
	 * ------------------------------------------------------------------ */

	function injectStyles() {
		if (document.getElementById('sdi-styles')) { return; }
		var css = [
			'.sdi-overlay{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:10000;display:flex;align-items:flex-start;justify-content:center;padding:3vh 12px;font-size:14px}',
			'.sdi-modal{background:#fff;color:#202122;width:min(1000px,96vw);max-height:94vh;display:flex;flex-direction:column;border-radius:8px;box-shadow:0 8px 40px rgba(0,0,0,.35);overflow:hidden}',
			'.sdi-header{display:flex;align-items:baseline;gap:10px;padding:12px 16px;background:#3366cc;color:#fff}',
			'.sdi-title{font-weight:700;font-size:16px}',
			'.sdi-sub{opacity:.85;font-size:12px}',
			'.sdi-close{margin-left:auto;background:transparent;border:0;color:#fff;font-size:22px;line-height:1;cursor:pointer}',
			'.sdi-controls{display:flex;flex-wrap:wrap;align-items:flex-end;gap:12px;padding:12px 16px 4px}',
			'.sdi-field{display:flex;flex-direction:column;font-size:12px;color:#54595d;flex:1 1 320px}',
			'.sdi-cat{margin-top:3px;padding:7px 9px;border:1px solid #a2a9b1;border-radius:4px;font-size:14px}',
			'.sdi-inline{display:flex;align-items:center;gap:5px;font-size:12px;color:#54595d;white-space:nowrap}',
			'.sdi-fetch,.sdi-import-all{background:#3366cc;color:#fff;border:0;padding:8px 16px;border-radius:4px;cursor:pointer;font-weight:600}',
			'.sdi-fetch:hover,.sdi-import-all:hover{background:#2a4b8d}',
			'.sdi-presets{display:flex;flex-wrap:wrap;gap:6px;padding:4px 16px 8px}',
			'.sdi-chip{background:#eaf3ff;border:1px solid #c8e1ff;color:#2a4b8d;border-radius:12px;padding:3px 10px;font-size:12px;cursor:pointer}',
			'.sdi-chip:hover{background:#d8ebff}',
			'.sdi-status{padding:6px 16px;font-size:13px;min-height:20px}',
			'.sdi-status.sdi-busy{color:#54595d}',
			'.sdi-status.sdi-ok{color:#14866d}',
			'.sdi-status.sdi-warn{color:#b32424}',
			'.sdi-bulk{padding:6px 16px;display:flex;align-items:center;gap:10px;border-top:1px solid #eaecf0}',
			'.sdi-bulk-note{font-size:12px;color:#54595d}',
			'.sdi-results{overflow:auto;padding:4px 8px 12px}',
			'.sdi-row{display:grid;grid-template-columns:1fr 1.3fr auto;gap:10px;align-items:center;padding:8px;border-bottom:1px solid #eaecf0}',
			'.sdi-row.sdi-ok{background:#eafaf1}',
			'.sdi-row.sdi-warn{background:#fdeaea}',
			'.sdi-cell-title a{color:#3366cc;text-decoration:none;font-weight:600}',
			'.sdi-cell-title a:hover{text-decoration:underline}',
			'.sdi-wd{font-weight:400!important;font-size:11px;color:#72777d!important;margin-left:6px}',
			'.sdi-cell-input{display:flex;flex-direction:column;gap:2px}',
			'.sdi-sd{padding:6px 8px;border:1px solid #a2a9b1;border-radius:4px;font-size:14px;width:100%;box-sizing:border-box}',
			'.sdi-count{font-size:11px;color:#72777d}',
			'.sdi-count-warn{color:#b32424;font-weight:700}',
			'.sdi-orig{font-size:11px;color:#72777d;font-style:italic}',
			'.sdi-cell-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}',
			'.sdi-import{background:#14866d;color:#fff;border:0;padding:6px 14px;border-radius:4px;cursor:pointer;font-weight:600}',
			'.sdi-import:hover{background:#0d6b56}',
			'.sdi-import:disabled{opacity:.6;cursor:default}',
			'.sdi-skip{background:#f8f9fa;border:1px solid #a2a9b1;color:#54595d;padding:6px 10px;border-radius:4px;cursor:pointer}',
			'.sdi-msg{flex-basis:100%;text-align:right;font-size:12px;color:#54595d}',
			'.sdi-preview{position:fixed;z-index:10001;max-width:420px;background:#fff;border:1px solid #a2a9b1;border-radius:6px;box-shadow:0 4px 18px rgba(0,0,0,.25);padding:10px 12px;font-size:13px;line-height:1.45;color:#202122;display:none;pointer-events:none}'
		].join('\n');
		var style = document.createElement('style');
		style.id = 'sdi-styles';
		style.textContent = css;
		document.head.appendChild(style);
	}

})();
