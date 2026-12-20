/* =========================================================
   Интерактивная карта поездки (несколько городов)
   Vanilla JS + Leaflet. Зависимостей нет.
   ========================================================= */

(function () {
  'use strict';

  var DATA = window.TRAVEL_DATA || { cities: [], categories: {}, priorities: {} };
  var PRIOS = DATA.priorities || {};

  // Текущий город и его данные; заполняются в applyCity()
  var city = null;
  var PLACES = [];
  var CATS = {};

  var el = {
    map: document.getElementById('map'),
    sidebar: document.getElementById('sidebar'),
    list: document.getElementById('place-list'),
    count: document.getElementById('places-count'),
    empty: document.getElementById('empty-state'),
    brandSub: document.getElementById('brand-sub'),
    brandMark: document.getElementById('brand-mark'),
    brandTitle: document.getElementById('brand-title'),
    citySelect: document.getElementById('city-select'),
    offlineNote: document.getElementById('offline-note'),
    geoNote: document.getElementById('geo-note'),
    geoPanel: document.getElementById('geo-panel'),
    geoToggle: document.getElementById('geo-toggle'),
    geoStatus: document.getElementById('geo-status'),
    search: document.getElementById('search'),
    searchClear: document.getElementById('search-clear'),
    catFilters: document.getElementById('category-filters'),
    prioFilters: document.getElementById('priority-filters'),
    legend: document.getElementById('legend'),
    legendToggle: document.getElementById('legend-toggle'),
    legendCats: document.getElementById('legend-cats'),
    legendPrios: document.getElementById('legend-priorities'),
    sheet: document.getElementById('sheet'),
    sheetInner: document.getElementById('sheet-inner'),
    hint: document.getElementById('map-hint'),
    resetView: document.getElementById('reset-view'),
    toggleSidebar: document.getElementById('toggle-sidebar')
  };

  var state = {
    cityId: null,
    cats: new Set(Object.keys(CATS)),
    maxPrio: 5,
    query: '',
    selected: null,
    markers: new Map(),
    visible: new Set(),
    geo: {
      active: false,
      suspended: false,
      watchId: null,
      follow: true,
      errors: 0,
      pos: null,
      accuracy: 0
    }
  };

  var PRIO_SEGMENTS = [
    { value: 1, label: '★1', title: 'Только обязательные места' },
    { value: 2, label: '★1–2', title: 'Обязательные и очень важные' },
    { value: 3, label: '★1–3', title: 'Первые три уровня важности' },
    { value: 5, label: 'Все', title: 'Показать все места' }
  ];

  /* ---------- Карта ---------- */

  // Центр, границы и зум задаются городом в applyCity()
  var map = L.map(el.map, {
    zoomControl: false,
    minZoom: 2,
    maxZoom: 19,
    scrollWheelZoom: true
  }).setView([20, 0], 2);

  // Все маркеры текущего города живут в одном слое — при смене города слой чистится
  var markerLayer = L.layerGroup().addTo(map);

  // Слой «моё местоположение» отдельный: смена города и фильтры его не трогают
  var userLayer = L.layerGroup().addTo(map);

  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
  }).addTo(map);

  L.control.zoom({ position: 'bottomright' }).addTo(map);

  // Офлайн: тайлы не грузятся — показываем плашку, список и карточки работают
  var tileErrors = 0;
  map.on('tileerror', function () {
    tileErrors += 1;
    if (tileErrors >= 3 && el.offlineNote) el.offlineNote.hidden = false;
  });
  map.on('tileload', function () {
    if (tileErrors > 0) {
      tileErrors = 0;
      if (el.offlineNote) el.offlineNote.hidden = true;
    }
  });

  /* ---------- Моё местоположение (геолокация) ---------- */

  // Отладочный режим: ?geotest=22.2792,114.1614 подставляет фиктивные координаты
  // и сразу включает слежение — удобно проверять без реального GPS.
  var GEO_TEST = (function () {
    var m = /[?&]geotest=(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(window.location.search || '');
    if (!m) return null;
    return { lat: parseFloat(m[1]), lng: parseFloat(m[2]), accuracy: 25 };
  })();

  var geoNoteTimer = null;

  function showGeoNote(text, kind, autoHideMs) {
    if (!el.geoNote) return;
    clearTimeout(geoNoteTimer);
    el.geoNote.textContent = text;
    el.geoNote.className = 'geo-note' + (kind ? ' is-' + kind : '');
    el.geoNote.hidden = false;
    if (autoHideMs) {
      geoNoteTimer = setTimeout(function () { el.geoNote.hidden = true; }, autoHideMs);
    }
  }

  function hideGeoNote() {
    clearTimeout(geoNoteTimer);
    if (el.geoNote) el.geoNote.hidden = true;
  }

  function geoBlockedReason() {
    if (GEO_TEST) return '';
    if (!navigator.geolocation) return 'Браузер не поддерживает геолокацию.';
    if (window.isSecureContext === false) {
      return 'Подключение не защищено (http://), поэтому браузер блокирует геолокацию. ' +
        'Откройте travel-map.html в Chrome из «Файлов» (file://) или по HTTPS-ссылке.';
    }
    return '';
  }

  function geoProvider() {
    if (GEO_TEST) {
      return {
        watch: function (onPos) {
          var id = 'test-' + setTimeout(function () {
            onPos({
              coords: { latitude: GEO_TEST.lat, longitude: GEO_TEST.lng, accuracy: GEO_TEST.accuracy },
              timestamp: Date.now()
            });
          }, 0);
          return id;
        },
        clear: function (id) {
          clearTimeout(Number(String(id).replace('test-', '')));
        }
      };
    }
    return {
      watch: function (onPos, onErr) {
        return navigator.geolocation.watchPosition(onPos, onErr, {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 5000
        });
      },
      clear: function (id) {
        navigator.geolocation.clearWatch(id);
      }
    };
  }

  function geoDistanceKm(lat1, lng1, lat2, lng2) {
    var R = 6371;
    var toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad;
    var dLng = (lng2 - lng1) * toRad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function fmtDistance(place) {
    if (!state.geo.pos || !place) return '';
    var km = geoDistanceKm(state.geo.pos.lat, state.geo.pos.lng, place.lat, place.lng);
    if (km < 1) return Math.max(10, Math.round(km * 100) * 10) + ' м';
    if (km < 10) return km.toFixed(1).replace('.', ',') + ' км';
    return Math.round(km) + ' км';
  }

  function setGeoUi() {
    var active = state.geo.active;

    if (el.geoBtn) {
      el.geoBtn.setAttribute('aria-pressed', String(active));
      var label = active ? 'Выключить отслеживание местоположения' : 'Показать моё местоположение';
      el.geoBtn.setAttribute('aria-label', label);
      el.geoBtn.title = label;
      el.geoBtn.classList.toggle('is-active', active);
    }

    if (el.geoPanel) el.geoPanel.hidden = !active;
    if (el.geoToggle) el.geoToggle.checked = active;

    if (el.geoStatus) {
      if (active && state.geo.pos) {
        el.geoStatus.textContent = 'точность ±' + Math.round(state.geo.accuracy) + ' м';
      } else if (active) {
        el.geoStatus.textContent = 'определяю…';
      } else {
        el.geoStatus.textContent = '';
      }
    }
  }

  // Перерисовать открытую карточку (строка «От вас: N км» зависит от позиции)
  function refreshOpenCard() {
    if (!state.selected) return;
    var place = byId(state.selected);
    if (place) renderCard(place);
  }

  function renderUserLocation() {
    userLayer.clearLayers();
    if (!state.geo.pos || !state.geo.active) return;

    var p = state.geo.pos;

    if (state.geo.accuracy > 0) {
      L.circle([p.lat, p.lng], {
        radius: state.geo.accuracy,
        color: '#2563eb',
        weight: 1,
        opacity: 0.5,
        fillColor: '#2563eb',
        fillOpacity: 0.08,
        interactive: false
      }).addTo(userLayer);
    }

    L.marker([p.lat, p.lng], {
      icon: L.divIcon({
        className: 'geo-marker',
        html: '<span class="geo-dot" aria-hidden="true"></span>',
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      }),
      interactive: false,
      keyboard: false,
      zIndexOffset: 500
    }).addTo(userLayer);
  }

  function onGeoPosition(position) {
    var c = position.coords;
    state.geo.errors = 0;

    var first = !state.geo.pos;
    var moved = first ||
      geoDistanceKm(state.geo.pos.lat, state.geo.pos.lng, c.latitude, c.longitude) > 0.005;

    if (!moved && Math.abs((state.geo.accuracy || 0) - (c.accuracy || 0)) < 20) return;

    state.geo.pos = { lat: c.latitude, lng: c.longitude };
    state.geo.accuracy = c.accuracy || 0;

    renderUserLocation();
    setGeoUi();
    refreshOpenCard();

    if (first) {
      map.setView([c.latitude, c.longitude], Math.max(map.getZoom(), 15), { animate: true });
      showGeoNote('Местоположение найдено. Координаты никуда не отправляются.', 'info', 5000);
    } else if (state.geo.follow) {
      map.panTo([c.latitude, c.longitude], { animate: true, duration: 0.4 });
    }
  }

  function onGeoError(error) {
    var code = error && error.code;

    if (code === 1) { // PERMISSION_DENIED
      stopWatchingGeo('Доступ к геолокации запрещён. Разрешите его в настройках сайта в браузере.');
      return;
    }

    state.geo.errors += 1;
    if (state.geo.errors >= 3) {
      stopWatchingGeo('Не удалось определить местоположение. Слежение выключено.');
      return;
    }
    showGeoNote('Не удалось определить местоположение, пробую ещё раз…', 'warn', 6000);
  }

  function startWatchingGeo() {
    var blocked = geoBlockedReason();
    if (blocked) {
      showGeoNote(blocked, 'warn', 9000);
      return;
    }
    if (state.geo.active) return;

    state.geo.active = true;
    state.geo.suspended = false;
    state.geo.errors = 0;
    state.geo.follow = true;

    hideGeoNote();
    setGeoUi();
    state.geo.watchId = geoProvider().watch(onGeoPosition, onGeoError);

    if (GEO_TEST) showGeoNote('Тестовый режим геолокации (?geotest).', 'info', 4000);
  }

  function stopWatchingGeo(reason) {
    if (state.geo.watchId !== null) {
      try { geoProvider().clear(state.geo.watchId); } catch (err) { /* уже остановлено */ }
      state.geo.watchId = null;
    }

    state.geo.active = false;
    state.geo.suspended = false;
    state.geo.pos = null;
    state.geo.follow = true;

    userLayer.clearLayers();
    setGeoUi();
    refreshOpenCard();

    if (reason) showGeoNote(reason, 'warn', 8000);
    else hideGeoNote();
  }

  function toggleGeo() {
    if (state.geo.active) stopWatchingGeo('Слежение за местоположением выключено.');
    else startWatchingGeo();
  }

  // Вкладка ушла в фон — ждём (экономим батарею), вернулась — продолжаем
  function onGeoVisibility() {
    if (!state.geo.active) return;

    if (document.hidden) {
      if (state.geo.watchId !== null) {
        try { geoProvider().clear(state.geo.watchId); } catch (err) { /* ignore */ }
        state.geo.watchId = null;
        state.geo.suspended = true;
      }
    } else if (state.geo.suspended) {
      state.geo.suspended = false;
      state.geo.watchId = geoProvider().watch(onGeoPosition, onGeoError);
    }
  }

  function createGeoControl() {
    var GeoControl = L.Control.extend({
      options: { position: 'bottomright' },
      onAdd: function () {
        var container = L.DomUtil.create('div', 'leaflet-control geo-control');
        var btn = L.DomUtil.create('button', 'geo-btn', container);
        btn.type = 'button';
        btn.setAttribute('aria-label', 'Показать моё местоположение');
        btn.setAttribute('aria-pressed', 'false');
        btn.title = 'Показать моё местоположение';
        btn.innerHTML = ICONS.locate;
        el.geoBtn = btn;

        L.DomEvent.disableClickPropagation(container);
        btn.addEventListener('click', function () { toggleGeo(); });
        return container;
      }
    });

    map.addControl(new GeoControl());

    var blocked = geoBlockedReason();
    if (blocked && el.geoBtn) {
      el.geoBtn.classList.add('is-blocked');
      el.geoBtn.title = blocked;
    }
  }

  /* ---------- Размеры и стили маркеров ---------- */

  // prio 1 → самый большой и жирный кружок, prio 5 → маленький
  function radius(prio) {
    return 6 + (6 - prio) * 3.1; // 21.5 … 9.1 px
  }

  function strokeWeight(prio) {
    return 1.2 + (6 - prio) * 0.65; // 4.45 … 1.85 px
  }

  // на обзорных зумах кружки меньше, чтобы город не «зарастал» точками
  function sizeFactor() {
    var zoom = map.getZoom();
    var base;
    if (zoom <= 11) base = 0.6;
    else if (zoom <= 12) base = 0.72;
    else if (zoom <= 13) base = 0.85;
    else base = 1;

    // на телефонах кружки чуть компактнее
    return window.innerWidth <= 600 ? base * 0.78 : base;
  }

  function applyMarkerSizes() {
    var factor = sizeFactor();
    PLACES.forEach(function (place) {
      var marker = state.markers.get(place.id);
      if (marker) marker.setRadius(radius(place.prio) * factor);
    });
  }

  var ICONS = {
    pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5A2.5 2.5 0 1112 6.5a2.5 2.5 0 010 5z"/></svg>',
    train: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2C8 2 5 2.5 5 6v9a3 3 0 003 3l-2 2v1h2l2-2h4l2 2h2v-1l-2-2a3 3 0 003-3V6c0-3.5-3-4-7-4zM7 7h10v5H7V7zm1 9.5a1.5 1.5 0 110-3 1.5 1.5 0 010 3zm8 0a1.5 1.5 0 110-3 1.5 1.5 0 010 3z"/></svg>',
    clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 100 20 10 10 0 000-20zm1 10.6l4 2.4-1 1.6-5-3V6h2v6.6z"/></svg>',
    bulb: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21h6v-2H9v2zm3-19a7 7 0 00-4 12.74V17a1 1 0 001 1h6a1 1 0 001-1v-2.26A7 7 0 0012 2z"/></svg>',
    route: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3l8 8-8 8v-5H4v-6h9V3z"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3v2h3.59l-7.3 7.29 1.42 1.42L19 6.41V10h2V3h-7zM5 5h5V3H3v18h18v-7h-2v5H5V5z"/></svg>',
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87L18.18 22 12 18.56 5.82 22 7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>',
    food: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 2v8a2 2 0 002 2v10h2V12a2 2 0 002-2V2h-1.5v7h-1V2H9v7H8V2H7zm11 0c-1.66 0-3 1.8-3 4 0 1.9 1 3.5 2 4v12h2V2h-1z"/></svg>',
    locate: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm8.94 3A8.994 8.994 0 0013 3.06V1h-2v2.06A8.994 8.994 0 003.06 11H1v2h2.06A8.994 8.994 0 0011 20.94V23h2v-2.06A8.994 8.994 0 0020.94 13H23v-2h-2.06zM12 19c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z"/></svg>'
  };

  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtRating(rating) {
    var n = Number(rating);
    return isFinite(n) ? n.toFixed(1).replace('.', ',') : '—';
  }

  function stars(rating) {
    var full = Math.round(rating);
    return '★'.repeat(full) + '☆'.repeat(5 - full);
  }

  function byId(id) {
    return PLACES.filter(function (p) { return p.id === id; })[0];
  }

  function normalize(text) {
    return String(text).toLowerCase().replace(/ё/g, 'е');
  }

  /* ---------- Маркеры ---------- */

  function createMarkers() {
    PLACES.forEach(function (place) {
      var color = CATS[place.cat].color;
      var marker = L.circleMarker([place.lat, place.lng], {
        radius: radius(place.prio),
        color: 'rgba(15, 23, 42, 0.55)',
        weight: strokeWeight(place.prio),
        fillColor: color,
        fillOpacity: 0.82,
        className: 'hk-marker',
        bubblingMouseEvents: false
      });

      marker.bindTooltip(
        esc(place.name) + (place.prio === 1 ? ' ★' : ''),
        {
          permanent: place.prio === 1,
          direction: 'top',
          offset: [0, -radius(place.prio) - 2],
          opacity: 0.96,
          className: 'place-tooltip' + (place.prio === 1 ? ' is-top' : '')
        }
      );

      marker.on('click', function () {
        selectPlace(place.id);
      });

      marker.on('mouseover', function () {
        marker.setStyle({ fillOpacity: 1 });
      });

      marker.on('mouseout', function () {
        if (state.selected !== place.id) marker.setStyle({ fillOpacity: 0.82 });
      });

      marker.addTo(markerLayer);
      state.markers.set(place.id, marker);
    });
  }

  /* ---------- Легенда ---------- */

  function hasPlacesInCat(key) {
    return PLACES.some(function (p) { return p.cat === key; });
  }

  function buildLegend() {
    var catsHtml = Object.keys(CATS).filter(hasPlacesInCat).map(function (key) {
      var cat = CATS[key];
      var count = PLACES.filter(function (p) { return p.cat === key; }).length;
      return '<li><span class="legend-dot" style="--c:' + cat.color + '"></span>' +
        '<span>' + esc(cat.label) + '</span>' +
        '<span style="margin-left:auto;color:#a8a29e">' + count + '</span></li>';
    }).join('');

    var steps = [1, 2, 3, 4, 5].map(function (n) {
      var size = Math.round(radius(n) * 1.15);
      return '<span class="prio-step"><i style="width:' + size + 'px;height:' + size +
        'px;opacity:' + (1 - (n - 1) * 0.1).toFixed(2) + '"></i>' + n + '</span>';
    }).join('');

    el.legendCats.innerHTML = catsHtml;
    el.legendPrios.innerHTML =
      '<div class="legend-priorities">' + steps + '</div>' +
      '<div class="prio-caption">Кружок больше и жирнее — место важнее. ' +
      '1 — обязательно, 5 — бонус.</div>';
  }

  /* ---------- Фильтры ---------- */

  function buildFilters() {
    el.catFilters.innerHTML = Object.keys(CATS).filter(hasPlacesInCat).map(function (key) {
      var cat = CATS[key];
      var count = PLACES.filter(function (p) { return p.cat === key; }).length;
      return '<button type="button" class="chip" data-cat="' + key + '" ' +
        'style="--chip-color:' + cat.color + '" aria-pressed="true">' +
        '<span class="chip-dot" aria-hidden="true"></span>' + esc(cat.label) +
        '<span style="opacity:.5">' + count + '</span></button>';
    }).join('');

    el.prioFilters.innerHTML = PRIO_SEGMENTS.map(function (seg) {
      return '<button type="button" class="segment" data-prio="' + seg.value + '" ' +
        'title="' + esc(seg.title) + '" aria-pressed="' + (seg.value === state.maxPrio) + '">' +
        seg.label + '</button>';
    }).join('');
  }

  function guideText(place) {
    var g = place.guide;
    if (!g) return '';
    var parts = [g.intro || ''];
    (g.blocks || []).forEach(function (b) {
      if (b && b.title) parts.push(b.title);
      if (b && b.text) parts.push(b.text);
      if (b && b.caption) parts.push(b.caption);
    });
    return parts.join(' ');
  }

  function haystack(place) {
    var cat = CATS[place.cat];
    return normalize([
      place.name, place.en, place.zh, place.area, place.desc,
      place.address, place.hours, place.cuisine, guideText(place),
      cat ? cat.label : ''
    ].join(' '));
  }

  function matches(place) {
    if (!state.cats.has(place.cat)) return false;
    if (place.prio > state.maxPrio) return false;
    if (state.query && haystack(place).indexOf(state.query) === -1) return false;
    return true;
  }

  function applyFilters() {
    state.visible = new Set();

    PLACES.forEach(function (place) {
      var marker = state.markers.get(place.id);
      var ok = matches(place);

      if (ok) {
        state.visible.add(place.id);
        if (!markerLayer.hasLayer(marker)) marker.addTo(markerLayer);
      } else if (markerLayer.hasLayer(marker)) {
        markerLayer.removeLayer(marker);
      }
    });

    renderList();
    el.count.textContent = String(state.visible.size);
    el.empty.hidden = state.visible.size > 0;

    if (state.selected && !state.visible.has(state.selected)) closeSheet();
  }

  /* ---------- Список мест ---------- */

  function renderList() {
    var items = PLACES
      .filter(function (p) { return state.visible.has(p.id); })
      .sort(function (a, b) {
        return a.prio - b.prio || a.name.localeCompare(b.name, 'ru');
      });

    el.list.innerHTML = items.map(function (place) {
      var cat = CATS[place.cat] || { color: '#94a3b8', label: '' };
      var dot = Math.round(radius(place.prio) * 0.8);
      var dotBorder = place.prio <= 2 ? 2 : 1.2;
      var ratingHtml = place.rating
        ? '<span class="rating-pill">' + fmtRating(place.rating.tripcom) +
          '<span>TA ' + fmtRating(place.rating.tripadvisor) + '</span></span>'
        : '';

      return '<li><button type="button" class="place-item' +
        (state.selected === place.id ? ' is-active' : '') + '" data-id="' + esc(place.id) + '">' +
        '<span class="place-dot" style="--c:' + cat.color + ';--dot:' + dot +
        'px;--dot-border:' + dotBorder + 'px" aria-hidden="true"><i></i></span>' +
        '<span class="place-body">' +
        '<span class="place-name' + (place.prio <= 2 ? ' is-top' : '') + '">' +
        esc(place.name) + (place.prio === 1 ? '<span class="place-prio">ТОП</span>' : '') +
        '</span>' +
        '<span class="place-meta">' +
        '<span class="cat-name" style="--c:' + cat.color + '">' + esc(cat.label) + '</span>' +
        '<span class="sep">·</span><span>' + esc(place.area) + '</span>' +
        '</span></span>' +
        ratingHtml +
        '</button></li>';
    }).join('');
  }

  /* ---------- Выбор места и карточка ---------- */

  function restyleMarker(id, selected) {
    var place = byId(id);
    var marker = state.markers.get(id);
    if (!place || !marker) return;

    marker.setStyle({
      weight: strokeWeight(place.prio) + (selected ? 1.6 : 0),
      fillOpacity: selected ? 1 : 0.82,
      color: selected ? '#0f172a' : 'rgba(15, 23, 42, 0.55)'
    });

    var node = marker.getElement();
    if (node) node.classList.toggle('is-selected', selected);
    if (selected) marker.bringToFront();
  }

  function ratingCard(name, color, value) {
    return '<div class="rating-card">' +
      '<div class="rating-brand"><span>' + esc(name) + '</span>' +
      '<span class="brand-dot" style="background:' + color + '"></span></div>' +
      '<div class="rating-value"><b>' + fmtRating(value) + '</b>' +
      '<span class="stars" aria-hidden="true">' + stars(value) + '</span>' +
      '<span class="approx">из 5</span></div>' +
      '</div>';
  }

  function fact(icon, label, valueHtml) {
    if (!valueHtml) return '';
    return '<div class="fact">' + icon +
      '<div><b>' + label + '</b><span>' + valueHtml + '</span></div></div>';
  }

  function renderGuide(place) {
    var g = place.guide;
    if (!g || (!g.intro && !(g.blocks && g.blocks.length))) return '';

    var blocksHtml = (g.blocks || []).map(function (b) {
      if (!b) return '';
      var photoHtml = b.photo
        ? '<figure class="guide-photo">' +
            '<img src="' + esc(b.photo) + '" alt="' +
              esc(b.caption || b.title || place.name) + '" loading="lazy" ' +
              'referrerpolicy="no-referrer" onerror="this.parentNode.remove()">' +
            (b.caption ? '<figcaption>' + esc(b.caption) + '</figcaption>' : '') +
          '</figure>'
        : '';
      return '<section class="guide-block">' +
        (b.title ? '<h3>' + esc(b.title) + '</h3>' : '') +
        photoHtml +
        (b.text ? '<p>' + esc(b.text) + '</p>' : '') +
        '</section>';
    }).join('');

    var linksHtml = '';
    if (g.links && g.links.length) {
      var linkItems = g.links.map(function (l) {
        if (!l || !l.url) return '';
        var site = l.site
          ? '<span class="guide-link-site">' + esc(l.site) + '</span>'
          : '';
        return '<li><a href="' + esc(l.url) + '" target="_blank" rel="noopener">' +
          esc(l.title || l.url) + '</a>' + site + '</li>';
      }).join('');
      if (linkItems) {
        linksHtml = '<section class="guide-block guide-links-block">' +
          '<h3>Статьи об этом месте</h3>' +
          '<ul class="guide-links">' + linkItems + '</ul>' +
          '</section>';
      }
    }

    return '<section class="guide">' +
      '<h3 class="guide-title">Гид по месту</h3>' +
      (g.intro ? '<p class="guide-intro">' + esc(g.intro) + '</p>' : '') +
      blocksHtml +
      linksHtml +
      '</section>';
  }

  function renderCard(place) {
    var cat = CATS[place.cat] || { color: '#94a3b8', label: '' };
    var prio = PRIOS[place.prio] || { label: '' };
    var dirUrl = 'https://www.google.com/maps/dir/?api=1&destination=' +
      place.lat + ',' + place.lng + '&travelmode=transit';
    var mapUrl = 'https://www.google.com/maps/search/?api=1&query=' +
      place.lat + ',' + place.lng;
    var reviewsUrl = 'https://www.tripadvisor.com/Search?q=' +
      encodeURIComponent((place.en || place.name) + ' ' + (city ? city.en : ''));

    var photoHtml = place.photo
      ? '<img src="' + place.photo + '" alt="' + esc(place.name) + ' — фото" ' +
        'loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">'
      : '';

    var altNames = [place.en, place.zh].filter(function (s) { return !!s; });
    var altHtml = altNames.length
      ? '<p class="card-title-en">' + esc(altNames.join(' · ')) + '</p>'
      : '';

    var ratingsHtml = place.rating
      ? '<div class="ratings">' +
          ratingCard('Trip.com', '#e11d48', place.rating.tripcom) +
          ratingCard('Tripadvisor', '#00aa6c', place.rating.tripadvisor) +
        '</div>'
      : '';

    var hoursHtml = place.hours
      ? fact(ICONS.clock, 'Часы работы',
        esc(place.hours) +
        (place.hoursNote ? '<span class="fact-note">' + esc(place.hoursNote) + '</span>' : ''))
      : '';

    var cuisineHtml = place.cuisine
      ? fact(ICONS.food, 'Кухня', esc(place.cuisine))
      : '';

    var badgeHtml = place.badge
      ? '<span class="tag tag-bib">' + esc(place.badge) + '</span>'
      : '';

    var michelinHtml = place.michelinUrl
      ? '<a class="btn" href="' + esc(place.michelinUrl) + '" target="_blank" rel="noopener">' +
        ICONS.star + '<span>Michelin Guide</span></a>'
      : '';

    var geoHtml = state.geo.pos
      ? fact(ICONS.locate, 'От вас', '<span id="geo-dist-value">' + esc(fmtDistance(place)) + '</span>')
      : '';

    var guideHtml = renderGuide(place);

    el.sheetInner.innerHTML =
      '<button type="button" class="sheet-close" data-close aria-label="Закрыть карточку">×</button>' +
      '<div class="place-card">' +
        '<figure class="photo" style="--c:' + cat.color + '">' +
          '<span class="photo-fallback">' + esc(place.name) + '</span>' +
          photoHtml +
          '<figcaption class="photo-caption">' + esc(place.area) + '</figcaption>' +
        '</figure>' +
        '<div>' +
          '<div class="card-eyebrow">' +
            '<span class="tag tag-cat" style="--c:' + cat.color + '">' +
              '<span class="legend-dot" style="--c:' + cat.color + '"></span>' +
              esc(cat.label) + '</span>' +
            '<span class="tag tag-prio' + (place.prio === 1 ? ' is-top' : '') + '">' +
              place.prio + ' · ' + esc(prio.label) + '</span>' +
            badgeHtml +
          '</div>' +
          '<h2 class="card-title" id="sheet-title">' + esc(place.name) + '</h2>' +
          altHtml +
          '<p class="card-desc">' + esc(place.desc) + '</p>' +
          ratingsHtml +
          '<div class="facts">' +
            fact(ICONS.pin, 'Адрес', esc(place.address)) +
            cuisineHtml +
            hoursHtml +
            geoHtml +
            fact(ICONS.train, 'Как добраться', esc(place.how)) +
            fact(ICONS.clock, 'Сколько времени', esc(place.time)) +
            fact(ICONS.bulb, 'Совет', place.tip ? '<span class="tip">' + esc(place.tip) + '</span>' : '') +
          '</div>' +
          guideHtml +
          '<div class="card-actions">' +
            '<a class="btn btn-primary" href="' + dirUrl + '" target="_blank" rel="noopener">' +
              ICONS.route + '<span>Маршрут</span></a>' +
            '<a class="btn" href="' + mapUrl + '" target="_blank" rel="noopener">' +
              ICONS.open + '<span>Google Maps</span></a>' +
            '<a class="btn" href="' + reviewsUrl + '" target="_blank" rel="noopener">' +
              ICONS.star + '<span>Отзывы</span></a>' +
            michelinHtml +
          '</div>' +
          '<p class="sheet-footnote">Рейтинги — ориентировочные значения Trip.com и ' +
            'Tripadvisor. Перед поездкой проверьте актуальные оценки, часы работы ' +
            'и необходимость бронирования.</p>' +
        '</div>' +
      '</div>';
  }

  var hideTimer = null;

  function openSheet() {
    clearTimeout(hideTimer);
    el.sheet.hidden = false;
    window.requestAnimationFrame(function () {
      el.sheet.classList.add('is-open');
    });
    document.body.classList.add('sheet-open');
  }

  // Снять выделение и закрыть карточку, не трогая адрес (#ссылка)
  function clearSelection() {
    if (!state.selected) return;

    var prev = state.selected;
    state.selected = null;
    restyleMarker(prev, false);

    el.sheet.classList.remove('is-open');
    document.body.classList.remove('sheet-open');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function () { el.sheet.hidden = true; }, 340);

    updateActiveListItem();
  }

  function closeSheet() {
    if (!state.selected) return;
    clearSelection();
    safeReplaceHash(city ? city.id : '');
  }

  function updateActiveListItem() {
    var buttons = el.list.querySelectorAll('.place-item');
    Array.prototype.forEach.call(buttons, function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-id') === state.selected);
    });
  }

  function focusPlace(place) {
    var zoom = Math.max(map.getZoom(), 14);
    var mapHeight = el.map.clientHeight;
    var sheetHeight = el.sheet.offsetHeight || 0;
    var desiredY = Math.max(90, (mapHeight - sheetHeight) / 2);

    var point = map.project(L.latLng(place.lat, place.lng), zoom);
    var center = map.unproject(point.add([0, mapHeight / 2 - desiredY]), zoom);
    var animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    map.setView(center, zoom, { animate: animate, duration: 0.6 });
  }

  function selectPlace(id, options) {
    options = options || {};
    var place = byId(id);
    if (!place || !state.visible.has(id)) return;

    if (state.selected && state.selected !== id) {
      restyleMarker(state.selected, false);
    }

    state.selected = id;
    restyleMarker(id, true);
    renderCard(place);
    openSheet();
    updateActiveListItem();

    if (options.focus !== false) focusPlace(place);

    el.hint.classList.add('is-hidden');
    if (window.innerWidth <= 900) toggleSidebar(false);

    safeReplaceHash(city.id + '/' + id);
  }

  // file:// и sandbox-контексты не всегда разрешают replaceState — не роняем страницу
  function safeReplaceHash(hash) {
    try {
      if (!window.history || !window.history.replaceState) return;
      var url = window.location.pathname + window.location.search + (hash ? '#' + hash : '');
      window.history.replaceState(null, '', url);
    } catch (err) {
      /* ссылка просто не обновится — сценарий не ломается */
    }
  }

  /* ---------- События ---------- */

  function toggleSidebar(open) {
    var isOpen = typeof open === 'boolean'
      ? open
      : !el.sidebar.classList.contains('is-open');

    el.sidebar.classList.toggle('is-open', isOpen);
    el.toggleSidebar.setAttribute('aria-expanded', String(isOpen));
  }

  function bindEvents() {
    el.toggleSidebar.addEventListener('click', function () { toggleSidebar(); });

    // Переключатель «Слежение за геопозицией»: выключить можно в один тап
    if (el.geoToggle) {
      el.geoToggle.addEventListener('change', function () {
        if (el.geoToggle.checked) startWatchingGeo();
        else stopWatchingGeo('Слежение за местоположением выключено.');
      });
    }

    document.addEventListener('visibilitychange', function () { onGeoVisibility(); });

    // пользователь сам сдвинул карту — больше не «дёргаем» её за позицией
    map.on('dragstart', function () { state.geo.follow = false; });

    if (el.citySelect) {
      el.citySelect.addEventListener('change', function (event) {
        switchCity(event.target.value);
      });
    }

    window.addEventListener('hashchange', function () {
      applyHash();
    });

    el.catFilters.addEventListener('click', function (event) {
      var chip = event.target.closest('.chip');
      if (!chip) return;

      var key = chip.getAttribute('data-cat');
      if (state.cats.has(key)) state.cats.delete(key);
      else state.cats.add(key);

      chip.setAttribute('aria-pressed', String(state.cats.has(key)));
      applyFilters();
    });

    el.prioFilters.addEventListener('click', function (event) {
      var btn = event.target.closest('.segment');
      if (!btn) return;

      state.maxPrio = Number(btn.getAttribute('data-prio'));
      Array.prototype.forEach.call(
        el.prioFilters.querySelectorAll('.segment'),
        function (seg) {
          seg.setAttribute('aria-pressed',
            String(Number(seg.getAttribute('data-prio')) === state.maxPrio));
        }
      );
      applyFilters();
    });

    el.list.addEventListener('click', function (event) {
      var item = event.target.closest('.place-item');
      if (item) selectPlace(item.getAttribute('data-id'));
    });

    el.search.addEventListener('input', function (event) {
      state.query = normalize(event.target.value.trim());
      el.searchClear.hidden = event.target.value.length === 0;
      applyFilters();
    });

    el.searchClear.addEventListener('click', function () {
      el.search.value = '';
      el.searchClear.hidden = true;
      state.query = '';
      applyFilters();
      el.search.focus();
    });

    el.sheetInner.addEventListener('click', function (event) {
      if (event.target.closest('[data-close]')) closeSheet();
    });

    el.legendToggle.addEventListener('click', function () {
      var collapsed = el.legend.getAttribute('data-collapsed') === 'true';
      el.legend.setAttribute('data-collapsed', String(!collapsed));
      el.legendToggle.setAttribute('aria-expanded', String(collapsed));
    });

    el.resetView.addEventListener('click', function () {
      state.cats = new Set(Object.keys(CATS));
      state.maxPrio = 5;
      state.query = '';
      el.search.value = '';
      el.searchClear.hidden = true;

      Array.prototype.forEach.call(
        el.catFilters.querySelectorAll('.chip'),
        function (chip) { chip.setAttribute('aria-pressed', 'true'); }
      );
      Array.prototype.forEach.call(
        el.prioFilters.querySelectorAll('.segment'),
        function (seg) {
          seg.setAttribute('aria-pressed',
            String(Number(seg.getAttribute('data-prio')) === 5));
        }
      );

      applyFilters();
      closeSheet();
      if (city && city.bounds) {
        map.flyToBounds(L.latLngBounds(city.bounds), { padding: [24, 24], duration: 0.7 });
      }
    });

    map.on('click', function () {
      closeSheet();
      if (window.innerWidth <= 900) toggleSidebar(false);
    });

    map.on('zoomend', applyMarkerSizes);

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        closeSheet();
        toggleSidebar(false);
      }
    });

    window.addEventListener('resize', function () {
      if (window.innerWidth > 900) toggleSidebar(false);
      applyMarkerSizes();
    });
  }

  /* ---------- Города ---------- */

  function cityById(id) {
    var cities = DATA.cities || [];
    for (var i = 0; i < cities.length; i++) {
      if (cities[i].id === id) return cities[i];
    }
    return null;
  }

  function buildCitySelect() {
    if (!el.citySelect) return;
    el.citySelect.innerHTML = DATA.cities.map(function (item) {
      return '<option value="' + esc(item.id) + '">' + esc(item.name) + '</option>';
    }).join('');
  }

  function updateFavicon(code) {
    var link = document.querySelector('link[rel="icon"]');
    if (!link) return;
    var svg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'>" +
      "<rect width='100' height='100' rx='24' fill='#0f172a'/>" +
      "<text x='50' y='68' font-size='46' font-family='Arial' font-weight='bold' " +
      "text-anchor='middle' fill='#f97316'>" + esc(code) + "</text></svg>";
    link.setAttribute('href', 'data:image/svg+xml,' + encodeURIComponent(svg));
  }

  function plural(n, one, few, many) {
    var m10 = n % 10;
    var m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  function updateCityTexts() {
    var mandatory = PLACES.filter(function (p) { return p.prio === 1; }).length;
    var catCount = Object.keys(CATS).filter(hasPlacesInCat).length;

    if (el.brandTitle) el.brandTitle.textContent = city.name + ' · карта поездки';
    el.brandSub.textContent = PLACES.length + ' ' +
      plural(PLACES.length, 'место', 'места', 'мест') + ' · ' +
      mandatory + ' ' + plural(mandatory, 'обязательное', 'обязательных', 'обязательных') + ' · ' +
      catCount + ' ' + plural(catCount, 'категория', 'категории', 'категорий');
    if (el.brandMark) el.brandMark.textContent = city.code;
    document.title = city.name + ' · интерактивная карта поездки';
    el.map.setAttribute('aria-label', 'Карта: ' + city.name + ', достопримечательности');
    updateFavicon(city.code);
  }

  // Применяет город: данные, маркеры, фильтры, вид карты и подписи.
  // state.selected сбрасывается без restyle — старые маркеры уже удалены.
  function applyCity(next) {
    city = next;
    PLACES = city.places || [];
    CATS = city.categories || {};
    state.cityId = city.id;
    state.cats = new Set(Object.keys(CATS));
    state.maxPrio = 5;
    state.query = '';
    state.selected = null;
    state.visible = new Set();
    state.geo.follow = false;

    el.search.value = '';
    el.searchClear.hidden = true;
    clearTimeout(hideTimer);
    el.sheet.classList.remove('is-open');
    el.sheet.hidden = true;
    document.body.classList.remove('sheet-open');

    markerLayer.clearLayers();
    state.markers.clear();
    map.setMinZoom(city.minZoom);
    map.setMaxZoom(city.maxZoom);

    buildFilters();
    buildLegend();
    createMarkers();
    applyMarkerSizes();
    applyFilters();

    updateCityTexts();
    if (el.citySelect) el.citySelect.value = city.id;

    if (city.bounds) {
      map.fitBounds(L.latLngBounds(city.bounds), { padding: [24, 24], animate: false });
    } else {
      map.setView(city.center, city.zoom, { animate: false });
    }

    safeReplaceHash(city.id);
  }

  function switchCity(id) {
    var next = cityById(id);
    if (!next || next.id === state.cityId) return;
    applyCity(next);
    if (window.innerWidth <= 900) toggleSidebar(false);
  }

  // Адрес: #город, #город/место или старый формат #место (ищется по всем городам)
  function resolveHash() {
    var cities = DATA.cities || [];
    var raw = decodeURIComponent(window.location.hash.replace(/^#/, ''));
    var i, j;

    if (!raw) return { city: cities[0], placeId: null };

    var slash = raw.indexOf('/');
    if (slash !== -1) {
      var byCity = cityById(raw.slice(0, slash));
      var placeId = raw.slice(slash + 1);
      if (byCity) return { city: byCity, placeId: placeId || null };
    }

    var direct = cityById(raw);
    if (direct) return { city: direct, placeId: null };

    for (i = 0; i < cities.length; i++) {
      for (j = 0; j < cities[i].places.length; j++) {
        if (cities[i].places[j].id === raw) {
          return { city: cities[i], placeId: raw };
        }
      }
    }

    return { city: cities[0], placeId: null };
  }

  function applyHash() {
    var target = resolveHash();
    if (!target || !target.city) return;

    if (target.city.id !== state.cityId) applyCity(target.city);

    if (target.placeId) {
      if (state.selected !== target.placeId) selectPlace(target.placeId);
    } else if (state.selected) {
      clearSelection();
    }
  }

  var hintTimer = null;

  function scheduleHintHide() {
    clearTimeout(hintTimer);
    el.hint.classList.remove('is-hidden');
    hintTimer = setTimeout(function () { el.hint.classList.add('is-hidden'); }, 9000);
  }

  /* ---------- Запуск ---------- */

  function init() {
    if (!DATA.cities || !DATA.cities.length) {
      el.brandSub.textContent = 'Нет данных о городах — проверьте файлы data/*.js';
      return;
    }

    buildCitySelect();
    createGeoControl();
    bindEvents();
    applyHash();
    scheduleHintHide();

    if (GEO_TEST) startWatchingGeo();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
