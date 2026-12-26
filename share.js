/*
 * share.js: the one script behind /l/<id> (a shared log), /s/<id> (a menu
 * scan's shared top picks) and /c/<id> (a shared collection). The page's only
 * data source is the public share-view Edge Function (glug-app,
 * docs/architecture/SHARE_LINKS_PLAN.md, sections 9 and 10 and "Collection
 * links"): one plain GET with no custom header and no credential, so no
 * preflight; no cookie, no storage, no analytics, no other request.
 *
 * Every string from the answer goes in with textContent (nothing in this file
 * assigns markup); an avatar <img> is set only for a URL under the project's
 * public avatars bucket, otherwise the initial is drawn (always for a
 * collection's owner: that answer carries no photo); the Open in Glug button
 * is glug://l/<id>, glug://s/<id> or glug://c/<id>, built from the validated
 * id alone, and never an automatic redirect (Safari shows an error dialog when
 * the app is not installed). The pages carry a CSP of script-src 'self', so
 * this file is loaded with defer and the HTML has no inline script, style or
 * handler.
 *
 * States: loading (the logo and a placeholder line), visible (the card and
 * the button), private (one line and nothing about the item or the person),
 * gone (one line and a smaller one under it), error (one line; a reload
 * retries). A path that is not a well-formed UUID is gone, with no request made. A collection has no private
 * and no gone: share-view answers visible or unavailable, and unavailable, like
 * a path that is not a well-formed UUID, is one generic page (one line, and
 * the button when there is an id) that never says whether the collection
 * exists.
 */
(function () {
  'use strict';

  var FUNCTION_URL = 'https://txjfbiriyceabushptlp.supabase.co/functions/v1/share-view';
  var AVATAR_PREFIX = 'https://txjfbiriyceabushptlp.supabase.co/storage/v1/object/public/avatars/';
  var AVATAR_REST = /^[A-Za-z0-9._\/-]+$/;
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var PATH = /^\/(l|s|c)\/([^\/]+)\/?$/;
  var KIND_OF_SEGMENT = { l: 'log', s: 'scan', c: 'collection' };
  var SEGMENT_OF_KIND = { log: 'l', scan: 's', collection: 'c' };
  var UNKNOWN_VINTAGE = 'UNKNOWN';
  /* Fixed English abbreviations, never Intl output, so "Sep" never becomes
     "Sept" with a browser's ICU data: the app's table (glug-app
     src/lib/format.ts). */
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var SVG_NS = 'http://www.w3.org/2000/svg';
  // Phosphor Icons, MapPin (light), MIT. The app's PlacePill draws the same pin.
  var MAP_PIN_D =
    'M128,66a38,38,0,1,0,38,38A38,38,0,0,0,128,66Zm0,64a26,26,0,1,1,26-26A26,26,0,0,1,128,130Zm0-112a86.1,86.1,0,0,0-86,86c0,30.91,14.34,63.74,41.47,94.94a252.32,252.32,0,0,0,41.09,38,6,6,0,0,0,6.88,0,252.32,252.32,0,0,0,41.09-38c27.13-31.2,41.47-64,41.47-94.94A86.1,86.1,0,0,0,128,18Zm0,206.51C113,212.93,54,163.62,54,104a74,74,0,0,1,148,0C202,163.62,143,212.93,128,224.51Z';

  /* The rating words (the app's wineRatingLabel), read out as the glasses'
     label. Looked up with hasOwn, never a bare index. */
  var RATINGS = { poor: 'Poor', fair: 'Fair', good: 'Good', great: 'Great', superb: 'Superb' };

  /* The page's words, in one place for Sadhana's pass. The Rare word is the
     app's RARE_COPY.badge. */
  var COPY = {
    unknownName: 'Someone',
    unknownWine: "This wine isn't available right now",
    tried: 'tried',
    at: 'at',
    picksAt: 'My top picks at',
    picks: 'My top picks',
    myCollection: 'My collection',
    rare: 'Rare',
    rated: 'Rated ',
    /* Whose score a pick shows (Adit's decision 49): "Maya's match 91%", the
       sharer's own match, never the visitor's. The words after the name are
       apart, so a long name is cut and the score never is: the app's
       LINK_COPY.scan.whoseMatch (glug-app src/config/linkCopy.ts). */
    matchRest: function (score) { return "'s match " + score + '%'; },
    matchSpoken: function (name, score) { return name + "'s match, " + score + ' percent'; },
    privateLog: 'This glug is private',
    privateScan: 'These picks are private',
    sharedCollection: 'Someone shared a Glug collection with you.',
    /* The app's READ_COPY.unavailable, title and lineOwn (glug-app
       src/config/readCopy.ts). */
    goneLog: "This glug isn't available",
    goneScan: "This scan isn't available",
    goneLine: 'It may have been deleted.',
    error: "Couldn't load this. Try again in a moment.",
    /* A collection's count ("1 wine", "12 wines"), the app's
       WINE_LIST_COPY.wines, and the line under a list the answer cut short. */
    wines: function (n) { return n === 1 ? '1 wine' : n + ' wines'; },
    more: function (n) { return 'and ' + n + ' more in Glug'; },
  };

  var stage = document.getElementById('share-stage');
  var button = document.getElementById('open-in-glug');
  var page = document.querySelector('[data-share-kind]');
  var pageKind = page ? page.getAttribute('data-share-kind') : null;

  function hasOwn(table, key) {
    return typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);
  }

  function str(value) {
    return typeof value === 'string' && value.trim() !== '' ? value : null;
  }

  function vintageOf(value) {
    var v = str(value);
    return v && v.trim() !== UNKNOWN_VINTAGE ? v : null;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function svg(tag) {
    return document.createElementNS(SVG_NS, tag);
  }

  function text(value) {
    return document.createTextNode(value);
  }

  /* Replace what the stage holds; the stage is aria-live, so the new content
     is read out. */
  function show(node) {
    while (stage.firstChild) stage.removeChild(stage.firstChild);
    stage.appendChild(node);
    stage.removeAttribute('aria-busy');
  }

  function showLine(sentence) {
    button.hidden = true;
    button.removeAttribute('href');
    show(el('h1', 'tagline', sentence));
  }

  /* The item is not there: the sentence for this page's kind and, under it,
     smaller, why that may be. */
  function showGone(kind) {
    button.hidden = true;
    button.removeAttribute('href');
    var both = el('div', 'share-gone');
    both.appendChild(el('h1', 'tagline', kind === 'log' ? COPY.goneLog : COPY.goneScan));
    both.appendChild(el('p', 'share-gone-line', COPY.goneLine));
    show(both);
  }

  /* The Open in Glug button for a validated id: glug://<segment>/<id>. */
  function offerApp(kind, id) {
    button.href = 'glug://' + SEGMENT_OF_KIND[kind] + '/' + id;
    button.hidden = false;
  }

  /* A collection's one page for everything share-view will not show (no such
     id, not Public, a private profile) and for a path with no well-formed id:
     the same line every time, so it never says whether the collection
     exists, and the button when there is an id to open. */
  function showCollectionGeneric(id) {
    showLine(COPY.sharedCollection);
    if (id) offerApp('collection', id);
  }

  /* The kind and the id from the path, or null: not a well-formed UUID, or a
     segment that is not this page's. The raw path is tested, so a percent
     escape never passes. */
  function parsePath() {
    var m = PATH.exec(location.pathname);
    if (!m) return null;
    var kind = hasOwn(KIND_OF_SEGMENT, m[1]) ? KIND_OF_SEGMENT[m[1]] : null;
    if (!kind || kind !== pageKind) return null;
    if (!UUID.test(m[2])) return null;
    return { kind: kind, id: m[2].toLowerCase() };
  }

  /* One request. A network failure, a non-2xx answer or a body that is not
     JSON is the error state; a reload retries. */
  function load(link) {
    var url = FUNCTION_URL + '?k=' + encodeURIComponent(link.kind) + '&id=' + encodeURIComponent(link.id);
    fetch(url, { method: 'GET', mode: 'cors', credentials: 'omit' })
      .then(function (res) {
        if (!res.ok) throw new Error('http ' + res.status);
        return res.json();
      })
      .then(function (body) {
        render(link, body);
      })
      .catch(function () {
        showLine(COPY.error);
      });
  }

  function render(link, body) {
    if (!body || typeof body !== 'object' || body.kind !== link.kind) return showLine(COPY.error);
    // A collection is answered visible or unavailable, never private or gone.
    if (link.kind === 'collection') {
      if (body.status === 'visible' && body.collection && typeof body.collection === 'object') {
        show(collectionCard(body.owner, body.collection));
        offerApp(link.kind, link.id);
        return;
      }
      if (body.status === 'unavailable') return showCollectionGeneric(link.id);
      return showLine(COPY.error);
    }
    switch (body.status) {
      case 'visible': {
        var item = link.kind === 'log' ? body.log : body.scan;
        if (!item || typeof item !== 'object') return showLine(COPY.error);
        var card = link.kind === 'log' ? logCard(body.sharer, item) : scanCard(body.sharer, item);
        show(card);
        offerApp(link.kind, link.id);
        return;
      }
      case 'private':
        return showLine(link.kind === 'log' ? COPY.privateLog : COPY.privateScan);
      case 'gone':
        return showGone(link.kind);
      default:
        return showLine(COPY.error);
    }
  }

  /* ── The pieces the two cards share ─────────────────────────────── */

  function initialOf(name) {
    var chars = Array.from((name || '').trim());
    return chars.length ? chars[0].toLocaleUpperCase() : '?';
  }

  function isAvatarUrl(value) {
    if (typeof value !== 'string' || value.indexOf(AVATAR_PREFIX) !== 0) return false;
    var rest = value.slice(AVATAR_PREFIX.length);
    return AVATAR_REST.test(rest) && rest.indexOf('..') === -1;
  }

  /* The avatar: the photo when its URL is under the public avatars bucket,
     else the initial; a photo that fails to load falls back to the initial.
     Decoration: the name beside it is the accessible text. */
  function avatar(name, url) {
    var circle = el('span', 'share-avatar');
    circle.setAttribute('aria-hidden', 'true');
    var initial = el('span', 'share-initial', initialOf(name));
    if (isAvatarUrl(url)) {
      var img = el('img', null);
      img.alt = '';
      img.addEventListener('error', function () {
        if (img.parentNode === circle) circle.replaceChild(initial, img);
      });
      img.src = url;
      circle.appendChild(img);
    } else {
      circle.appendChild(initial);
    }
    return circle;
  }

  /* The sharer's display name, or null when the answer has none. */
  function nameOf(sharer) {
    return sharer && typeof sharer === 'object' ? str(sharer.name) : null;
  }

  /* The card's head: the sharer and the logo. */
  function header(sharer) {
    var s = sharer && typeof sharer === 'object' ? sharer : {};
    var name = nameOf(s);
    var head = el('div', 'share-card-head');
    var person = el('div', 'share-person');
    person.appendChild(avatar(name, s.avatar_url));
    person.appendChild(el('span', 'share-name', name || COPY.unknownName));
    head.appendChild(person);
    var logo = el('img', 'share-card-logo');
    logo.src = '/assets/glug-logo-hand-green.png';
    logo.alt = 'glug';
    logo.width = 320;
    logo.height = 216;
    head.appendChild(logo);
    return head;
  }

  /* The Rare badge: a 9 px filled diamond and the word, in antique gold. */
  function rareBadge() {
    var badge = el('span', 'share-rare');
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', COPY.rare);
    var icon = svg('svg');
    icon.setAttribute('viewBox', '0 0 10 10');
    icon.setAttribute('width', '9');
    icon.setAttribute('height', '9');
    icon.setAttribute('aria-hidden', 'true');
    var path = svg('path');
    path.setAttribute('d', 'M5 0L10 5 5 10 0 5z');
    path.setAttribute('fill', 'currentColor');
    icon.appendChild(path);
    badge.appendChild(icon);
    badge.appendChild(text(COPY.rare));
    return badge;
  }

  var RATING_ORDER = ['poor', 'fair', 'good', 'great', 'superb'];
  /* Gul's glass, the one the app draws (glug-app RatingGlasses): the bowl and
   * the stem in a 24 x 35 box cropped from her 44 px glass, with a fill that
   * rises from the bowl's foot (y 28) up its 22 units, clipped to the bowl. */
  var GLASS_BOWL = 'M12 6H32C33 19 28 28 22 28C16 28 11 19 12 6Z';
  var GLASS_STEM = 'M22 28V38M22 38H15M22 38H29';
  var GLASS_FILL = [0.16, 0.36, 0.60, 0.82, 1];
  var GLASS_ON = '#464B36';  /* vine-olive */
  var GLASS_OFF = '#C4C3B0'; /* dust */
  var glassCount = 0;
  /* A saved rating as the app's rows draw it (RatingGlasses, 18 px tall):
   * five glasses, glass i filled to GLASS_FILL[i] when i is at or below the rating. */
  function ratingGlasses(rating) {
    var wrap = el('span', 'share-rating');
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', COPY.rated + RATINGS[rating].toLowerCase());
    var filled = RATING_ORDER.indexOf(rating);
    for (var i = 0; i < RATING_ORDER.length; i++) {
      var on = i <= filled;
      var colour = on ? GLASS_ON : GLASS_OFF;
      var icon = svg('svg');
      icon.setAttribute('viewBox', '10 4.5 24 35');
      icon.setAttribute('width', '12.34');
      icon.setAttribute('height', '18');
      icon.setAttribute('aria-hidden', 'true');
      if (on) {
        var clipId = 'share-glass-' + (glassCount++);
        var clip = svg('clipPath');
        clip.setAttribute('id', clipId);
        var clipBowl = svg('path');
        clipBowl.setAttribute('d', GLASS_BOWL);
        clip.appendChild(clipBowl);
        icon.appendChild(clip);
        var rise = 22 * GLASS_FILL[i];
        var fill = svg('rect');
        fill.setAttribute('x', '10');
        fill.setAttribute('y', String(28 - rise));
        fill.setAttribute('width', '24');
        fill.setAttribute('height', String(rise));
        fill.setAttribute('fill', colour);
        fill.setAttribute('clip-path', 'url(#' + clipId + ')');
        icon.appendChild(fill);
      }
      var parts = [GLASS_BOWL, GLASS_STEM];
      for (var j = 0; j < parts.length; j++) {
        var line = svg('path');
        line.setAttribute('d', parts[j]);
        line.setAttribute('fill', 'none');
        line.setAttribute('stroke', colour);
        line.setAttribute('stroke-width', '1.25');
        line.setAttribute('stroke-linecap', 'round');
        line.setAttribute('stroke-linejoin', 'round');
        line.setAttribute('vector-effect', 'non-scaling-stroke');
        icon.appendChild(line);
      }
      wrap.appendChild(icon);
    }
    return wrap;
  }

  /* The wine's name with its vintage after it, regular and muted. */
  function wineLine(className, name, vintage) {
    var line = el('span', className, name);
    if (vintage) {
      line.appendChild(text(' '));
      line.appendChild(el('span', 'share-vintage', vintage));
    }
    return line;
  }

  /* The short date, month first: "Nov 2" this year, "Nov 2, 2025" in another,
     in the visitor's local time, whatever their locale. The app's one short
     date (glug-app src/lib/format.ts formatShortDate); change both together.
     Null for a value that is not a date. */
  function dateLabel(value) {
    if (typeof value !== 'string') return null;
    var then = new Date(value);
    if (isNaN(then.getTime())) return null;
    var label = MONTHS[then.getMonth()] + ' ' + then.getDate();
    if (then.getFullYear() !== new Date().getFullYear()) label += ', ' + then.getFullYear();
    return { label: label, iso: then.toISOString() };
  }

  /* The same short date for a calendar day: logs.drank_on, 'YYYY-MM-DD' with
     no time and no zone. It is built from its three parts and checked as a
     real day, never read with new Date('YYYY-MM-DD'), which means UTC midnight
     and shows the day before to a visitor west of Greenwich. The iso is the
     day itself, which is what a <time> element takes for a date. Null for a
     value that is not a real day. */
  function dayLabel(value) {
    if (typeof value !== 'string') return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m) return null;
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    var then = new Date(y, mo - 1, d);
    if (then.getFullYear() !== y || then.getMonth() !== mo - 1 || then.getDate() !== d) return null;
    var label = MONTHS[mo - 1] + ' ' + d;
    if (y !== new Date().getFullYear()) label += ', ' + y;
    return { label: label, iso: value };
  }

  /* ── The log card ───────────────────────────────────────────────── */

  function placePill(name, neighborhood) {
    var pill = el('span', 'share-place');
    var pin = svg('svg');
    pin.setAttribute('viewBox', '0 0 256 256');
    pin.setAttribute('width', '14');
    pin.setAttribute('height', '14');
    pin.setAttribute('aria-hidden', 'true');
    pin.setAttribute('class', 'share-pin');
    var path = svg('path');
    path.setAttribute('d', MAP_PIN_D);
    path.setAttribute('fill', 'currentColor');
    pin.appendChild(path);
    pill.appendChild(pin);
    pill.appendChild(el('span', 'share-place-name', name));
    // The neighbourhood is read out, not shown: the app's pill names the
    // place as "Elder, Manhattan" and shows the name alone.
    if (neighborhood) pill.appendChild(el('span', 'share-sr', ', ' + neighborhood));
    return pill;
  }

  /* The date alone (the app's row dropped the colour dot and word). Null when
     there is nothing to print. */
  function metaLine(log) {
    var meta = el('p', 'share-meta');
    // The day it was drunk; an answer with none (null, or one from before
    // drank_on existed) falls back to the moment it was logged.
    var date = dayLabel(log.drank_on) || dateLabel(log.logged_at);
    if (date) {
      var time = el('time', null, date.label);
      time.dateTime = date.iso;
      meta.appendChild(time);
    }
    return meta.firstChild ? meta : null;
  }

  function logCard(sharer, log) {
    var card = el('article', 'share-card');
    card.setAttribute('data-share-card', 'log');
    card.appendChild(header(sharer));

    var main = el('div', 'share-main');
    main.appendChild(el('p', 'share-lead', COPY.tried));
    var body = el('div', 'share-body');
    var wine = el('p', 'share-wine');
    wine.appendChild(wineLine('share-wine-name', str(log.title) || COPY.unknownWine));
    body.appendChild(wine);
    var badges = el('div', 'share-badges');
    if (hasOwn(RATINGS, log.rating)) badges.appendChild(ratingGlasses(log.rating));
    if (log.is_rare === true) badges.appendChild(rareBadge());
    if (badges.firstChild) body.appendChild(badges);
    main.appendChild(body);
    card.appendChild(main);

    var foot = el('div', 'share-foot');
    var place = log.place && typeof log.place === 'object' ? log.place : null;
    var placeName = place ? str(place.name) : null;
    if (placeName) {
      var line = el('div', 'share-place-line');
      line.appendChild(el('span', 'share-at', COPY.at));
      line.appendChild(placePill(placeName, str(place.neighborhood)));
      foot.appendChild(line);
    }
    var meta = metaLine(log);
    if (meta) foot.appendChild(meta);
    if (foot.firstChild) card.appendChild(foot);
    return card;
  }

  /* ── The scan card ──────────────────────────────────────────────── */

  /* A producer or a name as the rule below compares it: lowercase, accents off,
     every space and punctuation mark gone. A word-final capital sigma
     lowercases to another letter in a whole string than on its own, so both
     are folded to one. */
  function labelKey(s) {
    return s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ς/gu, 'σ').replace(/[^\p{L}\p{N}]+/gu, '');
  }

  /* Decision 15 (Glug, 23 Dec 2026): the producer is left out of a wine's
     one-line name when the name already says it: the producer's letters and
     digits (accents, case, spaces and punctuation ignored) begin the name's, as
     a whole word, so a producer "Pia" does not swallow "Piazza Red". The app's
     copy: glug-app supabase/functions/_shared/wineWords.ts. Keep the two
     equal. */
  function nameRepeatsProducer(producer, name) {
    var key = labelKey(producer == null ? '' : String(producer));
    if (key === '') return false;
    var chars = Array.from((name == null ? '' : String(name)).normalize('NFD'));
    var built = '';
    for (var i = 0; i < chars.length; i++) {
      built += labelKey(chars[i]); /* '' for a mark, a space or punctuation */
      if (built.length < key.length) {
        if (key.slice(0, built.length) !== built) return false;
        continue;
      }
      if (built !== key) return false;
      var next = i + 1;
      while (next < chars.length && /\p{M}/u.test(chars[next])) next++; /* an accent belongs to its letter */
      return next === chars.length || !/[\p{L}\p{N}]/u.test(chars[next]);
    }
    return false;
  }

  /* "Maya's match 91%": the app's neutral Chip (sand, ink), never the bordeaux
     pill, which in the app is the viewer's own match. The name is cut with an
     ellipsis; the words after it never break or shrink. */
  function whoseMatch(name, match) {
    var pill = el('span', 'share-match');
    pill.setAttribute('role', 'img');
    pill.setAttribute('aria-label', COPY.matchSpoken(name, match));
    pill.appendChild(el('span', 'share-match-name', name));
    pill.appendChild(el('span', 'share-match-rest', COPY.matchRest(match)));
    return pill;
  }

  function pickRow(pick, sharerName) {
    var row = el('li', 'share-pick');
    var column = el('div', 'share-pick-text');
    var producerLine = el('span', 'share-pick-producer-line');
    var producer = str(pick.producer);
    var name = str(pick.name);
    if (producer && name && nameRepeatsProducer(producer, name)) producer = null;
    if (producer) producerLine.appendChild(el('span', 'share-pick-producer', producer));
    if (pick.rare === true) producerLine.appendChild(rareBadge());
    if (producerLine.firstChild) column.appendChild(producerLine);
    column.appendChild(wineLine('share-pick-name', name || COPY.unknownWine, vintageOf(pick.vintage)));
    row.appendChild(column);
    if (typeof pick.match === 'number' && isFinite(pick.match)) {
      row.appendChild(whoseMatch(sharerName, Math.round(pick.match)));
    }
    return row;
  }

  function scanCard(sharer, scan) {
    var card = el('article', 'share-card');
    card.setAttribute('data-share-card', 'scan');
    card.appendChild(header(sharer));

    var main = el('div', 'share-main');
    var venue = str(scan.venue);
    if (venue) {
      main.appendChild(el('p', 'share-lead', COPY.picksAt));
      main.appendChild(el('p', 'share-venue', venue));
    } else {
      main.appendChild(el('p', 'share-venue', COPY.picks));
    }
    card.appendChild(main);

    var list = el('ul', 'share-picks');
    var sharerName = nameOf(sharer) || COPY.unknownName;
    var picks = Array.isArray(scan.picks) ? scan.picks.slice(0, 3) : [];
    picks.forEach(function (pick) {
      if (pick && typeof pick === 'object') list.appendChild(pickRow(pick, sharerName));
    });
    if (list.firstChild) card.appendChild(list);
    return card;
  }

  /* ── The collection card ────────────────────────────────────────── */

  /* The four colours of the app's WineColorDot, looked up with hasOwn. */
  var COLOR_CLASS = {
    Red: 'share-color-red',
    White: 'share-color-white',
    'Rosé': 'share-color-rose',
    Orange: 'share-color-orange',
  };

  /* One wine, as a scan pick's row without the pill: the producer above (left
     out when the name repeats it), then a colour dot, the name and its
     vintage. The dot is decoration; the colour word is read out after the
     vintage instead. A wine with no colour has neither, as in the app. A wine
     with no name is named by its producer, as the app's row reads it
     (feedWineTitle); one with neither is not drawn (share-view drops those). */
  function collectionRow(wine) {
    var producer = str(wine.producer);
    var name = str(wine.name);
    if (!name) {
      name = producer;
      producer = null;
    }
    if (!name) return null;
    if (producer && nameRepeatsProducer(producer, name)) producer = null;

    var row = el('li', 'share-pick');
    var column = el('div', 'share-pick-text');
    if (producer) {
      var producerLine = el('span', 'share-pick-producer-line');
      producerLine.appendChild(el('span', 'share-pick-producer', producer));
      column.appendChild(producerLine);
    }
    var line = wineLine('share-pick-name', name, vintageOf(wine.vintage));
    if (hasOwn(COLOR_CLASS, wine.color)) {
      var dot = el('span', 'share-color-dot ' + COLOR_CLASS[wine.color]);
      dot.setAttribute('aria-hidden', 'true');
      line.insertBefore(dot, line.firstChild);
      line.appendChild(el('span', 'share-sr', ', ' + wine.color));
    }
    column.appendChild(line);
    row.appendChild(column);
    return row;
  }

  /* The owner (the name and the initial, never a photo), "My collection" over
     the collection's name, the count, then one row per wine the answer
     carries, and a last line for the wines it left out. */
  function collectionCard(owner, collection) {
    var card = el('article', 'share-card');
    card.setAttribute('data-share-card', 'collection');
    var o = owner && typeof owner === 'object' ? owner : {};
    card.appendChild(header({ name: o.name, avatar_url: null }));

    var main = el('div', 'share-main');
    var name = str(collection.name);
    if (name) {
      main.appendChild(el('p', 'share-lead', COPY.myCollection));
      main.appendChild(el('p', 'share-venue', name));
    } else {
      main.appendChild(el('p', 'share-venue', COPY.myCollection));
    }
    var count = Number.isInteger(collection.wine_count) && collection.wine_count >= 0 ? collection.wine_count : null;
    if (count !== null) main.appendChild(el('p', 'share-meta', COPY.wines(count)));
    card.appendChild(main);

    var list = el('ul', 'share-picks');
    var wines = Array.isArray(collection.wines) ? collection.wines : [];
    wines.forEach(function (wine) {
      var row = wine && typeof wine === 'object' ? collectionRow(wine) : null;
      if (row) list.appendChild(row);
    });
    var drawn = list.childNodes.length;
    if (drawn) card.appendChild(list);
    if (count !== null && count > drawn) card.appendChild(el('p', 'share-meta', COPY.more(count - drawn)));
    return card;
  }

  /* ── Start ──────────────────────────────────────────────────────── */

  if (!stage || !button || !pageKind) return;
  var link = parsePath();
  if (!link) {
    // A collection's page says the same for a path with no well-formed id as
    // for any it may not show, with no button: there is no id to open.
    if (pageKind === 'collection') showCollectionGeneric(null);
    else showGone(pageKind);
    return;
  }
  load(link);
})();
