(() => {
  'use strict';

  const DATA = window.TRAVEL_DATA;
  if (!DATA) {
    console.error('TRAVEL_DATA not found.');
    return;
  }

  // ==================== HELPERS ====================
  const fmtNum = (n) => new Intl.NumberFormat('en-US').format(Math.round(n || 0));

  function ccToFlag(cc) {
    if (!cc || cc.length !== 2) return '🌍';
    const base = 127397;
    return String.fromCodePoint(
      cc.toUpperCase().charCodeAt(0) + base,
      cc.toUpperCase().charCodeAt(1) + base
    );
  }

  const MODE_COLORS = {
    FLYING: '#ff9f1c',
    DRIVING: '#ff5c77',
    TRAIN: '#2ea8ff',
    FERRY: '#2fd68e',
    TRANSIT: '#9c72ff',
    WALKING: '#f472b6',
    CYCLING: '#fb923c',
    OTHER: '#64748b'
  };

  const MODE_LABELS = {
    FLYING: 'Flights',
    DRIVING: 'Road',
    TRAIN: 'Rail',
    FERRY: 'Ferry',
    TRANSIT: 'Transit',
    WALKING: 'Walking',
    CYCLING: 'Cycling',
    OTHER: 'Other'
  };

  const MODE_ICONS = {
    FLYING: '✈',
    DRIVING: '🚗',
    TRAIN: '🚆',
    FERRY: '⛴',
    TRANSIT: '🚊',
    WALKING: '🚶',
    CYCLING: '🚲',
    OTHER: '✦'
  };

  const MONTHS_SHORT = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

  function formatDateRange(start, end) {
    if (!start) return '';
    const s = start.split('-');
    const e = (end || start).split('-');
    const sm = MONTHS_SHORT[parseInt(s[1], 10) - 1] || '';
    const sd = parseInt(s[2], 10);
    if (start === end) return `${sm} ${sd}`;
    const em = MONTHS_SHORT[parseInt(e[1], 10) - 1] || '';
    const ed = parseInt(e[2], 10);
    if (sm === em) return `${sm} ${sd}–${ed}`;
    return `${sm} ${sd} – ${em} ${ed}`;
  }

  // Generate curved great-circle-like arc points between two lat/lngs
  function buildArcPoints(lat1, lon1, lat2, lon2, steps = 28) {
    const pts = [];
    const dLat = lat2 - lat1;
    let dLon = lon2 - lon1;
    // Keep within shortest longitude wrap visually
    if (Math.abs(dLon) > 180) {
      dLon = dLon > 0 ? dLon - 360 : dLon + 360;
    }
    const dist = Math.hypot(dLat, dLon);
    // Curve height proportional to distance
    const curve = Math.min(dist * 0.22, 18);
    // Perpendicular offset direction (bend gently poleward for elegance)
    const nx = -dLat / (dist || 1);
    const ny = dLon / (dist || 1);
    const sign = (lat1 + lat2) >= 0 ? 1 : -1;

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const arch = Math.sin(Math.PI * t) * curve;
      const lat = lat1 + dLat * t + (Math.abs(ny) * 0.35 + 0.65) * arch * 0.35 * sign;
      const lon = lon1 + dLon * t + nx * arch * 0.15;
      pts.push([Math.max(-85, Math.min(85, lat)), lon]);
    }
    return pts;
  }

  // ==================== STATE ====================
  const state = {
    yearIdx: 0,
    scope: 'year', // 'year' | 'cumulative' | 'all'
    view: 'stage', // 'stage' | 'passport' | 'records' | 'panorama'
    playing: false,
    speed: 1, // 1, 2, 4
    activeTripId: null,
    playTimer: null,
    playArcIdx: 0,
    cumulativeKmBeforeYear: []
  };

  // Precompute cumulative km before each year
  let runningKm = 0;
  DATA.years.forEach((y) => {
    state.cumulativeKmBeforeYear.push(runningKm);
    runningKm += y.stats.totalKm;
  });

  // ==================== DOM REFS ====================
  const $ = (id) => document.getElementById(id);
  const overtureEl = $('overture');
  const appEl = $('app');

  // ==================== INIT OVERTURE ====================
  function initOverture() {
    // Twinkling stars
    const starsEl = $('overture-stars');
    for (let i = 0; i < 65; i++) {
      const s = document.createElement('span');
      s.className = 'star';
      s.style.left = `${Math.random() * 100}%`;
      s.style.top = `${Math.random() * 100}%`;
      s.style.setProperty('--dur', `${2.5 + Math.random() * 4.5}s`);
      s.style.animationDelay = `${Math.random() * 4}s`;
      starsEl.appendChild(s);
    }

    const g = DATA.global;
    $('ov-km').textContent = fmtNum(g.totalKm);
    $('ov-orbits').textContent = `${g.earthOrbits}× around Earth · ${g.moonTrips}× to Moon`;
    $('ov-countries').textContent = g.totalCountries;
    $('ov-cities').textContent = `${g.totalCities} cities & regions`;
    $('ov-flights').textContent = fmtNum(g.totalFlights);
    $('ov-trips').textContent = `${g.totalTrips} journeys logged`;
    $('nav-passport-count').textContent = g.totalCountries;
  }

  function enterApp(autoPlay) {
    overtureEl.classList.add('closing');
    appEl.classList.remove('hidden');
    setTimeout(() => {
      overtureEl.classList.add('hidden');
      if (!map) initMap();
      map.invalidateSize();
      selectYear(0, true);
      if (autoPlay) {
        setTimeout(() => startPlayback(), 450);
      }
    }, 520);
  }

  // ==================== LEAFLET MAP ====================
  let map = null;
  let layerHistory = null;
  let layerActiveArcs = null;
  let layerPins = null;
  let layerHighlight = null;
  let cometMarker = null;

  function initMap() {
    map = L.map('map', {
      center: [32, 12],
      zoom: 3,
      minZoom: 1,
      maxZoom: 10,
      zoomSnap: 0.25,
      zoomControl: false,
      worldCopyJump: true
    });

    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri',
      maxZoom: 16
    }).addTo(map);

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    layerHistory = L.layerGroup().addTo(map);
    layerActiveArcs = L.layerGroup().addTo(map);
    layerPins = L.layerGroup().addTo(map);
    layerHighlight = L.layerGroup().addTo(map);
  }

  function drawArc(arc, targetLayer, opts = {}) {
    const color = opts.color || MODE_COLORS[arc.mode] || MODE_COLORS.OTHER;
    const weight = opts.weight || (arc.mode === 'FLYING' ? 3.2 : 2.6);
    const opacity = opts.opacity ?? (arc.mode === 'FLYING' ? 0.92 : 0.85);
    const pts = buildArcPoints(arc.fromLat, arc.fromLon, arc.toLat, arc.toLon, arc.km > 1500 ? 32 : 18);

    // Crisp cartoon ink outline under every active route so it pops like a Mario World overworld path!
    if (!opts.noGlow) {
      L.polyline(pts, {
        color: '#2b1e36',
        weight: weight + 2.6,
        opacity: opacity * 0.65,
        dashArray: arc.mode === 'FLYING' ? '7 6' : (arc.mode === 'FERRY' ? '4 6' : null),
        interactive: false
      }).addTo(targetLayer);
    }

    const line = L.polyline(pts, {
      color,
      weight,
      opacity,
      dashArray: arc.mode === 'FLYING' ? '7 6' : (arc.mode === 'FERRY' ? '4 6' : null)
    }).addTo(targetLayer);

    if (!opts.silent) {
      line.bindTooltip(
        `<strong>${MODE_ICONS[arc.mode] || ''} ${arc.fromCity} → ${arc.toCity}</strong><br>${arc.date} · ${fmtNum(arc.km)} km`,
        { sticky: true, direction: 'top' }
      );
    }
    return pts;
  }

  function drawPin(pin, targetLayer, isFaded = false) {
    const radius = isFaded
      ? 4
      : Math.max(5.5, Math.min(11, 4.8 + Math.log2(pin.visits + 1) * 1.1));

    const isNew = pin.isNew && !isFaded;
    const marker = L.circleMarker([pin.lat, pin.lon], {
      radius,
      color: '#2b1e36',
      weight: isFaded ? 1.5 : 2.5,
      fillColor: isNew ? '#ffca28' : (isFaded ? '#cbd5e1' : '#ff5c77'),
      fillOpacity: isFaded ? 0.65 : 0.96
    }).addTo(targetLayer);

    const newBadge = isNew ? ' <span style="background:#ffca28;border:2px solid #2b1e36;border-radius:6px;padding:1px 5px;font-size:0.78em;font-weight:700">★ NEW!</span>' : '';
    marker.bindPopup(
      `<div style="min-width:155px">
        <div style="font-size:1.05em;font-weight:700;margin-bottom:2px">${ccToFlag(pin.cc)} ${pin.city}</div>
        <div style="color:#5c4b6e;font-size:0.9em;margin-bottom:5px">${pin.country}${newBadge}</div>
        <div style="font-size:0.8em;color:#e11d48;font-weight:700">
          ${pin.visits} visit${pin.visits > 1 ? 's' : ''} · ${pin.hours}h · ${pin.firstDate || ''}
        </div>
      </div>`
    );
    return marker;
  }

  function renderMapForCurrentState(fitBounds = true) {
    if (!map) return;
    layerHistory.clearLayers();
    layerActiveArcs.clearLayers();
    layerPins.clearLayers();
    layerHighlight.clearLayers();
    if (cometMarker) {
      map.removeLayer(cometMarker);
      cometMarker = null;
    }

    const y = DATA.years[state.yearIdx];
    const boundsPts = [];

    if (state.scope === 'all') {
      DATA.years.forEach((yrObj) => {
        yrObj.arcs.forEach((a) => {
          drawArc(a, layerActiveArcs, { opacity: 0.45, weight: 1.5, noGlow: true, silent: true });
          boundsPts.push([a.fromLat, a.fromLon], [a.toLat, a.toLon]);
        });
      });
      // Unique all-time pins
      const seen = new Set();
      DATA.years.forEach((yrObj) => {
        yrObj.pins.forEach((p) => {
          const k = `${p.city}|${p.cc}`;
          if (!seen.has(k)) {
            seen.add(k);
            drawPin(p, layerPins, false);
            boundsPts.push([p.lat, p.lon]);
          }
        });
      });
    } else {
      if (state.scope === 'cumulative') {
        for (let i = 0; i < state.yearIdx; i++) {
          const prev = DATA.years[i];
          prev.arcs.forEach((a) => {
            drawArc(a, layerHistory, {
              color: '#94a3b8',
              opacity: 0.18,
              weight: 1.2,
              noGlow: true,
              silent: true
            });
          });
          prev.pins.forEach((p) => drawPin(p, layerHistory, true));
        }
      }

      // Draw current year's arcs & pins
      y.arcs.forEach((a) => {
        drawArc(a, layerActiveArcs);
        boundsPts.push([a.fromLat, a.fromLon], [a.toLat, a.toLon]);
      });
      y.pins.forEach((p) => {
        drawPin(p, layerPins, false);
        boundsPts.push([p.lat, p.lon]);
      });
    }

    if (fitBounds && boundsPts.length > 0) {
      const b = L.latLngBounds(boundsPts);
      const isMobile = window.innerWidth <= 720;
      map.flyToBounds(b, {
        paddingTopLeft: isMobile ? [22, 74] : [56, 68],
        paddingBottomRight: isMobile ? [22, 60] : [56, 56],
        maxZoom: state.scope === 'all' ? (isMobile ? 2 : 3) : 6,
        duration: 0.9
      });
    }
  }

  function highlightTrip(trip) {
    if (!map) return;
    state.activeTripId = trip.id;
    layerHighlight.clearLayers();

    document.querySelectorAll('.trip-card').forEach((el) => {
      el.classList.toggle('active', el.dataset.tripId === trip.id);
    });

    const pts = [];
    const y = DATA.years[state.yearIdx];
    const home = DATA.meta.home;

    // Draw highlighted route from home -> destinations
    let prev = [home.lat, home.lon];
    trip.destinations.forEach((d) => {
      pts.push([d.lat, d.lon]);
      const arcPts = buildArcPoints(prev[0], prev[1], d.lat, d.lon, 28);
      L.polyline(arcPts, {
        color: '#2b1e36',
        weight: 8,
        opacity: 0.85
      }).addTo(layerHighlight);
      L.polyline(arcPts, {
        color: '#ffca28',
        weight: 4.5,
        opacity: 1
      }).addTo(layerHighlight);

      const m = L.circleMarker([d.lat, d.lon], {
        radius: 9,
        color: '#2b1e36',
        weight: 3,
        fillColor: '#ff5c77',
        fillOpacity: 1
      }).addTo(layerHighlight);
      m.bindPopup(
        `<strong>${ccToFlag(d.cc)} ${d.city}, ${d.country}</strong><br>${formatDateRange(trip.startDate, trip.endDate)} · ${d.visits} visits (${d.hours}h)`
      );
      if (d.city === trip.primaryDest.city) {
        setTimeout(() => m.openPopup(), 700);
      }
      prev = [d.lat, d.lon];
    });

    if (pts.length > 0) {
      map.flyToBounds(L.latLngBounds(pts), {
        padding: [90, 90],
        maxZoom: 8,
        duration: 0.9
      });
    }
  }

  // ==================== RENDER PLAYBILL & MARQUEE ====================
  function selectYear(idx, fitBounds = true) {
    state.yearIdx = Math.max(0, Math.min(DATA.years.length - 1, idx));
    state.activeTripId = null;
    const y = DATA.years[state.yearIdx];

    // Marquee
    $('marquee-act').textContent = `WORLD ${state.yearIdx + 1}`;
    $('marquee-year').textContent = y.year;
    $('marquee-title').textContent = y.actTitle;
    if (!state.playing) {
      $('marquee-date-ticker').classList.add('hidden');
      $('marquee-live-leg').classList.add('hidden');
    }

    // Odometer
    const cumKm = state.yearIdx === DATA.years.length - 1
      ? DATA.global.totalKm
      : state.cumulativeKmBeforeYear[state.yearIdx] + y.stats.totalKm;
    $('live-odometer').textContent = `${fmtNum(cumKm)} km`;

    // Playbill Header
    $('pb-act-roman').textContent = `WORLD ${state.yearIdx + 1}`;
    $('pb-home').textContent = `${y.homeCity.toUpperCase()}, ${y.homeCC}`;
    $('pb-year-heading').textContent = y.year;
    $('pb-act-title').textContent = y.actTitle;

    // KPIs
    $('kpi-km').textContent = fmtNum(y.stats.totalKm);
    $('kpi-flights').textContent = fmtNum(y.stats.flights);
    $('kpi-countries').textContent = y.stats.countries;
    $('kpi-days').textContent = y.stats.daysAway;

    // New Passport Stamps / Countries
    const newContainer = $('pb-new-countries');
    newContainer.innerHTML = '';
    $('pb-new-cities-meta').textContent = `+${y.stats.newCities} new cities`;
    if (y.stats.newCountries.length > 0) {
      y.stats.newCountries.forEach((c) => {
        const chip = document.createElement('span');
        chip.className = 'stamp-chip';
        chip.textContent = `${ccToFlag(c.cc)} ${c.name}`;
        newContainer.appendChild(chip);
      });
    } else {
      // Show top revisited countries
      y.countries.slice(0, 6).forEach((c) => {
        const chip = document.createElement('span');
        chip.className = 'stamp-chip revisit';
        chip.textContent = `${ccToFlag(c.cc)} ${c.name}`;
        newContainer.appendChild(chip);
      });
    }

    // Furthest destination meta
    if (y.furthest) {
      $('pb-furthest-meta').textContent = `Furthest: ${y.furthest.city} (${fmtNum(y.furthest.kmFromHome)} km)`;
    } else {
      $('pb-furthest-meta').textContent = '';
    }

    // Monthly Bars
    const mBars = $('pb-monthly-bars');
    mBars.innerHTML = '';
    const maxM = Math.max(...y.monthlyKm, 1);
    y.monthlyKm.forEach((km, mi) => {
      const wrap = document.createElement('div');
      wrap.className = 'm-bar-wrap';
      wrap.title = `${MONTHS_SHORT[mi]} ${y.year}: ${fmtNum(km)} km (${y.monthlyFlights[mi]} flights)`;
      const bar = document.createElement('div');
      bar.className = 'm-bar';
      bar.style.height = `${Math.max(5, Math.round((km / maxM) * 100))}%`;
      wrap.appendChild(bar);
      mBars.appendChild(wrap);
    });

    // Transport Mode Stack
    const modeStack = $('pb-mode-stack');
    const modeLegend = $('pb-mode-legend');
    modeStack.innerHTML = '';
    modeLegend.innerHTML = '';
    const modes = [
      ['FLYING', y.stats.flyingKm],
      ['DRIVING', y.stats.drivingKm],
      ['TRAIN', y.stats.trainKm],
      ['WALKING', y.stats.walkingKm],
      ['TRANSIT', y.stats.transitKm],
      ['FERRY', y.stats.ferryKm],
      ['CYCLING', y.stats.cyclingKm]
    ].filter(([, v]) => v > 0);
    const sumModes = modes.reduce((acc, [, v]) => acc + v, 0) || 1;
    modes.forEach(([m, v]) => {
      const pct = (v / sumModes) * 100;
      const seg = document.createElement('div');
      seg.className = 'mode-seg';
      seg.style.width = `${pct}%`;
      seg.style.background = MODE_COLORS[m];
      seg.title = `${MODE_LABELS[m]}: ${fmtNum(v)} km (${pct.toFixed(1)}%)`;
      modeStack.appendChild(seg);
    });
    modes.slice(0, 4).forEach(([m, v]) => {
      const item = document.createElement('span');
      item.innerHTML = `<i class="dot" style="background:${MODE_COLORS[m]};margin-right:4px"></i>${MODE_LABELS[m]} ${fmtNum(v)} km`;
      modeLegend.appendChild(item);
    });

    // Trips List
    const tripsList = $('pb-trips-list');
    tripsList.innerHTML = '';
    $('pb-trips-count').textContent = `${y.trips.length} featured · ${y.allTripsCount} total`;

    if (y.trips.length === 0) {
      tripsList.innerHTML = '<div style="color:var(--text-muted);font-size:0.84rem">Mostly local &amp; regional exploration this year.</div>';
    } else {
      y.trips.forEach((trip) => {
        const card = document.createElement('button');
        card.className = 'trip-card';
        card.dataset.tripId = trip.id;
        const flags = trip.countries.slice(0, 3).map((c) => ccToFlag(c.cc)).join(' ');
        card.innerHTML = `
          <div class="trip-card-top">
            <span class="trip-date">${formatDateRange(trip.startDate, trip.endDate)}</span>
            <span class="trip-badge">${trip.days}d · ${MODE_ICONS[trip.primaryMode] || '✦'}</span>
          </div>
          <div class="trip-title">${flags} ${trip.title}</div>
          <div class="trip-meta">
            <span>${fmtNum(trip.maxDistFromHomeKm)} km from home</span>
            ${trip.totalKm > 0 ? `<span>· ${fmtNum(trip.totalKm)} km logged</span>` : ''}
          </div>
        `;
        card.addEventListener('click', () => {
          stopPlayback();
          highlightTrip(trip);
        });
        tripsList.appendChild(card);
      });
    }

    // Update Filmstrip
    updateFilmstripActive();

    // Update Map (unless playback is actively streaming arcs for this year)
    if (!state.playing) {
      renderMapForCurrentState(fitBounds);
    }
  }

  // ==================== FILMSTRIP SCRUBBER ====================
  function buildFilmstrip() {
    const strip = $('filmstrip');
    strip.innerHTML = '';
    const maxKm = Math.max(...DATA.years.map((y) => y.stats.totalKm), 1);

    DATA.years.forEach((y, idx) => {
      const btn = document.createElement('button');
      btn.className = 'year-slot';
      btn.dataset.idx = idx;
      btn.title = `${y.year} (${y.actTitle}) — ${fmtNum(y.stats.totalKm)} km · ${y.stats.flights} flights`;

      const barPct = Math.max(8, Math.round((y.stats.totalKm / maxKm) * 100));
      btn.innerHTML = `
        <div class="year-slot-bar-wrap">
          <div class="year-slot-bar" style="height:${barPct}%"></div>
        </div>
        <span class="year-slot-lbl">${String(y.year).slice(2)}</span>
      `;
      btn.addEventListener('click', () => {
        stopPlayback();
        switchView('stage');
        selectYear(idx, true);
      });
      strip.appendChild(btn);
    });
  }

  function updateFilmstripActive() {
    document.querySelectorAll('.year-slot').forEach((el) => {
      const i = parseInt(el.dataset.idx, 10);
      el.classList.toggle('active', i === state.yearIdx);
      el.classList.toggle('visited', i < state.yearIdx);
    });
  }

  // ==================== ANIMATED TIME-TRAVEL PLAYBACK ====================
  function updatePlayButtonUI() {
    $('icon-play').classList.toggle('hidden', state.playing);
    $('icon-pause').classList.toggle('hidden', !state.playing);
  }

  function startPlayback() {
    switchView('stage');
    if (state.scope === 'all') {
      state.scope = 'cumulative';
      document.querySelectorAll('#map-scope-toggle .seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.scope === state.scope);
      });
    }
    state.playing = true;
    updatePlayButtonUI();
    playAct(state.yearIdx);
  }

  function stopPlayback() {
    state.playing = false;
    if (state.playTimer) {
      clearTimeout(state.playTimer);
      state.playTimer = null;
    }
    if (cometMarker && map) {
      map.removeLayer(cometMarker);
      cometMarker = null;
    }
    $('marquee-date-ticker').classList.add('hidden');
    $('marquee-live-leg').classList.add('hidden');
    updatePlayButtonUI();
  }

  function playAct(idx) {
    if (!state.playing) return;
    if (idx >= DATA.years.length) {
      stopPlayback();
      return;
    }

    selectYear(idx, false);
    const y = DATA.years[idx];

    // Prepare layers for streaming playback
    layerHistory.clearLayers();
    layerActiveArcs.clearLayers();
    layerPins.clearLayers();
    layerHighlight.clearLayers();

    if (state.scope === 'cumulative') {
      for (let i = 0; i < idx; i++) {
        DATA.years[i].arcs.forEach((a) => {
          drawArc(a, layerHistory, {
            color: '#94a3b8',
            opacity: 0.16,
            weight: 1.1,
            noGlow: true,
            silent: true
          });
        });
        DATA.years[i].pins.forEach((p) => drawPin(p, layerHistory, true));
      }
    }

    // Fit map to this year's geographic footprint
    const pts = y.pins.map((p) => [p.lat, p.lon]);
    y.arcs.forEach((a) => pts.push([a.fromLat, a.fromLon], [a.toLat, a.toLon]));
    if (pts.length > 0) {
      const isMobile = window.innerWidth <= 720;
      map.flyToBounds(L.latLngBounds(pts), {
        paddingTopLeft: isMobile ? [22, 74] : [56, 68],
        paddingBottomRight: isMobile ? [22, 60] : [56, 56],
        maxZoom: 6,
        duration: 0.85
      });
    }

    // Stream arcs chronologically
    const arcs = y.arcs;
    let arcIdx = 0;
    const baseKm = state.cumulativeKmBeforeYear[idx];
    const totalYearArcKm = arcs.reduce((s, a) => s + a.km, 0) || 1;
    let streamedArcKm = 0;

    // Sample arcs if there are tons so each year takes ~4-7 seconds at 1x
    const stepMs = Math.max(70, Math.min(340, Math.round(4400 / Math.max(arcs.length, 6)))) / state.speed;

    $('marquee-date-ticker').classList.remove('hidden');
    $('marquee-live-leg').classList.remove('hidden');

    // Pin index by city for popping in pins as we arrive
    const pinsByCity = new Map();
    y.pins.forEach((p) => pinsByCity.set(p.city, p));
    const drawnPins = new Set();

    function stepNextArc() {
      if (!state.playing) return;
      if (arcIdx >= arcs.length) {
        // Draw any remaining pins for this year
        y.pins.forEach((p) => {
          if (!drawnPins.has(p.city)) drawPin(p, layerPins, false);
        });
        $('live-odometer').textContent = `${fmtNum(baseKm + y.stats.totalKm)} km`;

        // Pause briefly on completed year, then advance to next act!
        state.playTimer = setTimeout(() => {
          if (idx + 1 < DATA.years.length) {
            playAct(idx + 1);
          } else {
            stopPlayback();
            renderMapForCurrentState(false);
          }
        }, 1450 / state.speed);
        return;
      }

      const a = arcs[arcIdx++];
      drawArc(a, layerActiveArcs);

      // Move comet marker to arrival point
      if (cometMarker) map.removeLayer(cometMarker);
      cometMarker = L.circleMarker([a.toLat, a.toLon], {
        radius: 8,
        color: '#2b1e36',
        weight: 3,
        fillColor: '#ffca28',
        fillOpacity: 1
      }).addTo(map);

      // Pop in destination pin if known
      if (pinsByCity.has(a.toCity) && !drawnPins.has(a.toCity)) {
        drawPin(pinsByCity.get(a.toCity), layerPins, false);
        drawnPins.add(a.toCity);
      }

      // Update live HUD
      const mLabel = MONTHS_SHORT[(a.month || 1) - 1] || '';
      $('marquee-date-ticker').textContent = `${mLabel} ${y.year}`;
      $('leg-mode-icon').textContent = MODE_ICONS[a.mode] || '✦';
      $('leg-route').textContent = `${a.fromCity} → ${a.toCity}`;
      $('leg-km').textContent = `${fmtNum(a.km)} km`;

      streamedArcKm += a.km;
      const frac = Math.min(1, streamedArcKm / totalYearArcKm);
      $('live-odometer').textContent = `${fmtNum(baseKm + y.stats.totalKm * frac)} km`;

      state.playTimer = setTimeout(stepNextArc, stepMs);
    }

    state.playTimer = setTimeout(stepNextArc, 550 / state.speed);
  }

  // ==================== OVERLAY VIEWS ====================
  function buildPassportView() {
    const grid = $('passport-grid');
    grid.innerHTML = '';
    const passport = DATA.global.passport;
    $('passport-summary').textContent =
      `${passport.length} countries and territories visited across sixteen years! Click any country to jump to the year you first arrived.`;

    passport.forEach((p) => {
      const card = document.createElement('div');
      card.className = 'passport-stamp';
      card.innerHTML = `
        <div class="stamp-top">
          <span class="stamp-flag">${ccToFlag(p.cc)}</span>
          <span class="stamp-first-yr">W${p.firstYear - 2010} · '${String(p.firstYear).slice(2)}</span>
        </div>
        <div class="stamp-country">${p.name}</div>
        <div class="stamp-meta">${p.years.length} year${p.years.length > 1 ? 's' : ''} · ${fmtNum(p.visits)} visit${p.visits > 1 ? 's' : ''}</div>
      `;
      card.addEventListener('click', () => {
        const yIdx = DATA.years.findIndex((y) => y.year === p.firstYear);
        switchView('stage');
        if (yIdx >= 0) {
          selectYear(yIdx, false);
          const matchPin = DATA.years[yIdx].pins.find((pin) => pin.cc === p.cc);
          if (matchPin && map) {
            map.flyTo([matchPin.lat, matchPin.lon], 6, { duration: 1.0 });
          } else {
            renderMapForCurrentState(true);
          }
        }
      });
      grid.appendChild(card);
    });
  }

  function buildRecordsView() {
    const extGrid = $('extremes-grid');
    extGrid.innerHTML = '';
    const ex = DATA.global.extremes;
    const cards = [
      { dir: 'NORTHERNMOST POINT', data: ex.north, extra: `${ex.north.lat.toFixed(2)}° N` },
      { dir: 'SOUTHERNMOST POINT', data: ex.south, extra: `${Math.abs(ex.south.lat).toFixed(2)}° S` },
      { dir: 'EASTERNMOST POINT', data: ex.east, extra: `${ex.east.lon.toFixed(2)}° E` },
      { dir: 'WESTERNMOST POINT', data: ex.west, extra: `${Math.abs(ex.west.lon).toFixed(2)}° W` },
      { dir: 'FURTHEST FROM HOME', data: ex.furthest, extra: `${fmtNum(ex.furthest.distFromZurich)} km from Zürich` }
    ];

    cards.forEach((c) => {
      const el = document.createElement('div');
      el.className = 'extreme-card';
      el.innerHTML = `
        <div class="extreme-dir">${c.dir}</div>
        <div class="extreme-city">${ccToFlag(c.data.cc)} ${c.data.city}</div>
        <div class="extreme-country">${c.data.country} · First visited ${c.data.firstYear}</div>
        <div class="extreme-coord">${c.extra}</div>
      `;
      el.addEventListener('click', () => {
        const yIdx = DATA.years.findIndex((y) => y.year === c.data.firstYear);
        switchView('stage');
        if (yIdx >= 0) selectYear(yIdx, false);
        if (map) map.flyTo([c.data.lat, c.data.lon], 7, { duration: 1.1 });
      });
      extGrid.appendChild(el);
    });

    const citiesGrid = $('top-cities-grid');
    citiesGrid.innerHTML = '';
    DATA.global.topDestinations.slice(0, 20).forEach((city, i) => {
      const el = document.createElement('div');
      el.className = 'city-rank-card';
      el.innerHTML = `
        <div class="city-rank-num">${i + 1}</div>
        <div>
          <div class="city-rank-name">${ccToFlag(city.cc)} ${city.city}</div>
          <div class="city-rank-sub">${city.country} · ${city.years.length} yrs · ${fmtNum(city.visits)} visits</div>
        </div>
      `;
      el.addEventListener('click', () => {
        const yIdx = DATA.years.findIndex((y) => y.year === city.years[city.years.length - 1]);
        switchView('stage');
        if (yIdx >= 0) selectYear(yIdx, false);
        if (map) map.flyTo([city.lat, city.lon], 8, { duration: 1.0 });
      });
      citiesGrid.appendChild(el);
    });
  }

  function buildPanoramaView() {
    const g = DATA.global;
    const peakYear = DATA.years.reduce((best, y) => (y.stats.totalKm > best.stats.totalKm ? y : best), DATA.years[0]);
    const mostCountriesYear = DATA.years.reduce((best, y) => (y.stats.countries > best.stats.countries ? y : best), DATA.years[0]);

    $('panorama-cards').innerHTML = `
      <div class="pano-stat-card">
        <div class="pano-stat-val">${fmtNum(g.totalKm)} km</div>
        <div class="pano-stat-lbl">Total Distance (${g.earthOrbits}× Earth)</div>
      </div>
      <div class="pano-stat-card">
        <div class="pano-stat-val">${peakYear.year}</div>
        <div class="pano-stat-lbl">Peak Year (${fmtNum(peakYear.stats.totalKm)} km)</div>
      </div>
      <div class="pano-stat-card">
        <div class="pano-stat-val">${mostCountriesYear.year}</div>
        <div class="pano-stat-lbl">Most Countries in a Year (${mostCountriesYear.stats.countries})</div>
      </div>
      <div class="pano-stat-card">
        <div class="pano-stat-val">${fmtNum(g.totalVisits)}</div>
        <div class="pano-stat-lbl">Total Places Visited</div>
      </div>
    `;

    const barsEl = $('panorama-bars');
    barsEl.innerHTML = '';
    const maxKm = Math.max(...DATA.years.map((y) => y.stats.totalKm), 1);
    DATA.years.forEach((y, idx) => {
      const col = document.createElement('div');
      col.className = 'pano-col';
      col.title = `${y.year}: ${fmtNum(y.stats.totalKm)} km · ${y.stats.flights} flight${y.stats.flights === 1 ? '' : 's'} · ${y.stats.countries} countries`;
      const pct = Math.max(4, Math.round((y.stats.totalKm / maxKm) * 100));
      const shortKm = y.stats.totalKm >= 1000 ? `${Math.round(y.stats.totalKm / 1000)}k` : y.stats.totalKm;
      col.innerHTML = `
        <span class="pano-val">${shortKm}</span>
        <div class="pano-bar-track"><div class="pano-bar" style="height:${pct}%"></div></div>
        <span class="pano-yr">${String(y.year).slice(2)}</span>
      `;
      col.addEventListener('click', () => {
        switchView('stage');
        selectYear(idx, true);
      });
      barsEl.appendChild(col);
    });

    const modesEl = $('alltime-modes');
    modesEl.innerHTML = '';
    const entries = Object.entries(g.modeKm).filter(([, v]) => v > 0);
    const maxMode = Math.max(...entries.map(([, v]) => v), 1);
    entries.forEach(([m, v]) => {
      const pct = Math.max(2, Math.round((v / maxMode) * 100));
      const row = document.createElement('div');
      row.className = 'mode-row';
      row.innerHTML = `
        <div class="mode-row-top">
          <span>${MODE_ICONS[m] || '✦'} ${MODE_LABELS[m] || m}</span>
          <span style="font-family:var(--font-pixel);font-size:0.62rem;color:var(--coral-deep)">${fmtNum(v)} km</span>
        </div>
        <div class="mode-bar-bg">
          <div class="mode-bar-fill" style="width:${pct}%;background:${MODE_COLORS[m] || '#94a3b8'}"></div>
        </div>
      `;
      modesEl.appendChild(row);
    });
  }

  function switchView(viewName) {
    state.view = viewName;
    if (viewName !== 'stage') stopPlayback();

    document.querySelectorAll('.nav-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.view === viewName);
    });

    $('view-stage').classList.toggle('hidden', viewName !== 'stage');
    $('view-passport').classList.toggle('hidden', viewName !== 'passport');
    $('view-records').classList.toggle('hidden', viewName !== 'records');
    $('view-panorama').classList.toggle('hidden', viewName !== 'panorama');

    if (viewName === 'stage' && map) {
      setTimeout(() => map.invalidateSize(), 60);
    }
  }

  // ==================== EVENT LISTENERS ====================
  $('btn-start-revue').addEventListener('click', () => enterApp(true));
  $('btn-explore-atlas').addEventListener('click', () => enterApp(false));
  $('btn-back-overture').addEventListener('click', () => {
    stopPlayback();
    overtureEl.classList.remove('hidden', 'closing');
  });

  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.addEventListener('click', () => switchView(tab.dataset.view));
  });

  document.querySelectorAll('#map-scope-toggle .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.scope = btn.dataset.scope;
      document.querySelectorAll('#map-scope-toggle .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      if (!state.playing) renderMapForCurrentState(true);
    });
  });

  $('btn-fit-map').addEventListener('click', () => renderMapForCurrentState(true));

  $('btn-prev-year').addEventListener('click', () => {
    stopPlayback();
    switchView('stage');
    selectYear(state.yearIdx - 1, true);
  });

  $('btn-next-year').addEventListener('click', () => {
    stopPlayback();
    switchView('stage');
    selectYear(state.yearIdx + 1, true);
  });

  $('btn-play-pause').addEventListener('click', () => {
    if (state.playing) {
      stopPlayback();
    } else {
      if (state.yearIdx >= DATA.years.length - 1) state.yearIdx = 0;
      startPlayback();
    }
  });

  const SPEEDS = [1, 2, 4];
  $('btn-speed').addEventListener('click', () => {
    const nextIdx = (SPEEDS.indexOf(state.speed) + 1) % SPEEDS.length;
    state.speed = SPEEDS[nextIdx];
    $('btn-speed').textContent = `${state.speed}×`;
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (!overtureEl.classList.contains('hidden')) return;
    if (e.code === 'Space' && e.target.tagName !== 'BUTTON') {
      e.preventDefault();
      $('btn-play-pause').click();
    } else if (e.code === 'ArrowRight') {
      $('btn-next-year').click();
    } else if (e.code === 'ArrowLeft') {
      $('btn-prev-year').click();
    }
  });

  // ==================== BOOT ====================
  initOverture();
  buildFilmstrip();
  buildPassportView();
  buildRecordsView();
  buildPanoramaView();
})();
