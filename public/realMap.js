// Real geospatial map powered by self-hosted Leaflet 1.9.4 + CARTO Dark Matter / Esri Satellite tiles.
// Displays real Chennai–Chengalpattu GST Road (NH-45 style) corridor geometry, interactive breaker pins,
// P1 hazard ripple rings, live vehicle puck, and dynamic speed-adaptive warning cone in true meters.

import { offsetLatLon } from '/engine/geo.js';

export class RealCorridorMap {
  constructor(elId) {
    this.elId = elId;
    this.map = null;
    this.vehicleMarker = null;
    this.conePoly = null;
    this.breakerLayer = null;
    this.hotspotLayer = null;
    this.routeLayer = null;
    this.tileMode = 'dark';
    this.darkTiles = null;
    this.satTiles = null;
    this.lastCenterTime = 0;
  }

  init(corridor) {
    const el = document.getElementById(this.elId);
    if (!el || typeof window === 'undefined' || !window.L) return false;
    const L = window.L;

    this.map = L.map(el, {
      center: [12.891, 80.101],
      zoom: 13,
      zoomControl: false,
      attributionControl: true,
    });
    L.control.zoom({ position: 'bottomright' }).addTo(this.map);

    this.darkTiles = L.tileLayer(
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 19,
        className: 'cb-osm-dark',
      }
    );
    this.satTiles = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: '&copy; Esri World Imagery',
        maxZoom: 18,
      }
    );
    this.darkTiles.addTo(this.map);

    this.routeLayer = L.layerGroup().addTo(this.map);
    this.hotspotLayer = L.layerGroup().addTo(this.map);
    this.breakerLayer = L.layerGroup().addTo(this.map);

    // Draw real highway polyline with casing
    const latlngs = corridor.route.map((p) => [p.lat, p.lon]);
    L.polyline(latlngs, { color: 'rgba(0, 212, 255, 0.16)', weight: 10, lineCap: 'round' }).addTo(this.routeLayer);
    L.polyline(latlngs, { color: '#38bdf8', weight: 2.5, opacity: 0.9, dashArray: '6 5' }).addTo(this.routeLayer);

    // Fit nicely
    this.map.fitBounds(L.latLngBounds(latlngs).pad(0.18));

    // Warning cone polygon (updated every tick)
    this.conePoly = L.polygon([], {
      color: '#00d4ff',
      weight: 1,
      fillColor: '#00d4ff',
      fillOpacity: 0.18,
    }).addTo(this.map);

    // Live vehicle marker
    const puckIcon = L.divIcon({
      className: 'cb-vehicle-icon',
      html: '<div class="cb-v-ring"></div><div class="cb-v-dot"></div>',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });
    const p0 = corridor.route[0];
    this.vehicleMarker = L.marker([p0.lat, p0.lon], { icon: puckIcon, zIndexOffset: 900 }).addTo(this.map);

    this.renderBreakers(corridor.breakers);
    setTimeout(() => this.map && this.map.invalidateSize(), 200);
    return true;
  }

  toggleLayer() {
    if (!this.map) return 'dark';
    if (this.tileMode === 'dark') {
      this.map.removeLayer(this.darkTiles);
      this.satTiles.addTo(this.map);
      this.tileMode = 'sat';
    } else {
      this.map.removeLayer(this.satTiles);
      this.darkTiles.addTo(this.map);
      this.tileMode = 'dark';
    }
    return this.tileMode;
  }

  recenter(corridor) {
    if (!this.map || !corridor) return;
    const L = window.L;
    this.map.fitBounds(L.latLngBounds(corridor.route.map((p) => [p.lat, p.lon])).pad(0.18));
  }

  renderBreakers(breakers = []) {
    if (!this.breakerLayer || !window.L) return;
    const L = window.L;
    this.breakerLayer.clearLayers();
    for (const b of breakers) {
      const col = b.severity === 'critical' ? '#FF3B30' : !b.marked ? '#FF9F0A' : '#00D084';
      const icon = L.divIcon({
        className: 'cb-brk-icon',
        html: `<div class="cb-b-dot" style="background:${col}; box-shadow:0 0 12px ${col};"></div><span class="cb-b-lbl">${b.id}${b.marked ? '' : '*'}</span>`,
        iconSize: [14, 14],
        iconAnchor: [7, 7],
      });
      L.marker([b.lat, b.lon], { icon })
        .bindPopup(
          `<div style="font-family:system-ui;font-size:12px;color:#0f172a;min-width:170px;">` +
          `<strong>${b.id}: ${b.name}</strong><br/>` +
          `Status: <b>${b.marked ? 'Marked' : 'UNMARKED / UNLIT'}</b><br/>` +
          `Rec. speed: ${b.recommendedSpeedKmh} km/h · Est. hump ${b.heightCmEst} cm<br/>` +
          `Reports: ${b.reports} (sample data)` +
          `</div>`
        )
        .addTo(this.breakerLayer);
    }
  }

  renderHotspots(fixList = []) {
    if (!this.hotspotLayer || !window.L) return;
    const L = window.L;
    this.hotspotLayer.clearLayers();
    for (const c of fixList) {
      if (c.priorityBand === 'P1_URGENT') {
        L.circle([c.lat, c.lon], {
          radius: 110,
          color: '#FF3B30',
          weight: 1.5,
          fillColor: '#FF3B30',
          fillOpacity: 0.16,
        }).addTo(this.hotspotLayer);
      } else if (c.priorityBand === 'P2_HIGH') {
        L.circle([c.lat, c.lon], {
          radius: 65,
          color: '#FF9F0A',
          weight: 1,
          fillColor: '#FF9F0A',
          fillOpacity: 0.10,
        }).addTo(this.hotspotLayer);
      }
    }
  }

  updateVehicle({ lat, lon, headingDeg, warnDistM = 65, warningActive = false, crashState = 'NORMAL' }) {
    if (!this.map || !this.vehicleMarker || !this.conePoly) return;
    this.vehicleMarker.setLatLng([lat, lon]);

    const el = this.vehicleMarker.getElement();
    if (el) {
      const dot = el.querySelector('.cb-v-dot');
      const ring = el.querySelector('.cb-v-ring');
      const isDanger = crashState === 'COUNTDOWN' || crashState === 'DISPATCHED';
      const col = isDanger ? '#FF3B30' : warningActive ? '#FF9F0A' : '#00D4FF';
      if (dot) dot.style.background = col;
      if (ring) {
        ring.style.borderColor = col;
        ring.className = isDanger ? 'cb-v-ring danger-pulse' : 'cb-v-ring';
      }
    }

    // Build accurate forward cone polygon in real lat/lon meters
    const d = Math.max(45, Math.min(240, warnDistM || 65));
    const half = 22;
    const pts = [[lat, lon]];
    for (let a = -half; a <= half; a += 11) {
      const p = offsetLatLon(lat, lon, headingDeg + a, d);
      pts.push([p.lat, p.lon]);
    }
    this.conePoly.setLatLngs(pts);
    const isDanger = crashState === 'COUNTDOWN' || crashState === 'DISPATCHED';
    const col = isDanger ? '#FF3B30' : warningActive ? '#FF9F0A' : '#00D4FF';
    this.conePoly.setStyle({ color: col, fillColor: col, fillOpacity: isDanger ? 0.28 : warningActive ? 0.24 : 0.15 });
  }

  invalidate() {
    if (this.map) setTimeout(() => this.map.invalidateSize(), 120);
  }
}
