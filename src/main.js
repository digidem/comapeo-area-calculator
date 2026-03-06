import './styles.css'
import L from 'leaflet'
import * as turf from '@turf/turf'
import { BUILT_IN_PRESETS, DEFAULTS, PARAM_FIELDS, PROFILE_STORAGE_KEY } from './config.js'
import { extractPoints } from './calculator.js'

const app = document.querySelector('#app')

app.innerHTML = `
  <div class="shell">
    <section class="panel controls">
      <div class="hero">
        <p class="eyebrow">CoMapeo Coverage</p>
        <h1>Area calculator for point GeoJSONs</h1>
        <p class="lede">Load a GeoJSON with points, tweak the spatial rules, compare resulting coverage areas, and export each generated polygon layer.</p>
      </div>

      <label class="upload">
        <span>Input GeoJSON</span>
        <input id="file-input" type="file" accept=".geojson,.json,application/geo+json,application/json" />
      </label>

      <div class="actions">
        <button id="run-all" type="button" disabled>Calculate all methods</button>
        <button id="save-profile" type="button">Save current profile</button>
      </div>

      <section class="presets">
        <div class="results-head">
          <h2>Profiles</h2>
          <p>Apply a built-in preset or save your own parameter combination.</p>
        </div>
        <div id="preset-list" class="preset-list"></div>
        <div id="saved-profiles" class="saved-profiles"></div>
      </section>

      <div class="grid">
        <label>
          <span>Observed buffer (m)</span>
          <input id="observedBufferMeters" type="number" min="1" step="1" value="${DEFAULTS.observedBufferMeters}" />
        </label>
        <label>
          <span>Connectivity A (km)</span>
          <input id="connectivity10Km" type="number" min="0.1" step="0.1" value="${DEFAULTS.connectivity10Km}" />
        </label>
        <label>
          <span>Connectivity B (km)</span>
          <input id="connectivity30Km" type="number" min="0.1" step="0.1" value="${DEFAULTS.connectivity30Km}" />
        </label>
        <label>
          <span>Cluster distance (km)</span>
          <input id="clusterDistanceKm" type="number" min="0.1" step="0.1" value="${DEFAULTS.clusterDistanceKm}" />
        </label>
        <label>
          <span>Hull max edge (km)</span>
          <input id="hullMaxEdgeKm" type="number" min="0.1" step="0.1" value="${DEFAULTS.hullMaxEdgeKm}" />
        </label>
        <label>
          <span>Hull fallback buffer (km)</span>
          <input id="hullFallbackBufferKm" type="number" min="0.1" step="0.1" value="${DEFAULTS.hullFallbackBufferKm}" />
        </label>
        <label>
          <span>Grid cell size (km)</span>
          <input id="gridCellKm" type="number" min="0.1" step="0.1" value="${DEFAULTS.gridCellKm}" />
        </label>
      </div>

      <div class="status-wrap">
        <p id="status" class="status">Load a GeoJSON file to begin.</p>
        <p id="dataset-summary" class="dataset-summary"></p>
      </div>

      <section class="results">
        <div class="results-head">
          <div>
            <h2>Methods</h2>
            <p>Areas are calculated geodesically by Turf. Cards default to hectares and can be switched to square meters or square kilometers.</p>
          </div>
          <label class="unit-switch">
            <span>Area unit</span>
            <select id="area-unit">
              <option value="ha">ha</option>
              <option value="m2">m²</option>
              <option value="km2">km²</option>
            </select>
          </label>
        </div>
        <div id="results-list" class="results-list"></div>
      </section>
    </section>

    <section class="panel map-panel">
      <div class="map-toolbar">
        <div>
          <p class="eyebrow">Preview</p>
          <h2>Coverage geometry</h2>
        </div>
        <div id="layer-legend" class="legend"></div>
      </div>
      <div id="map"></div>
    </section>
  </div>
`

const state = {
  sourceName: '',
  points: null,
  results: [],
  currentLayerId: null,
  activePresetId: 'balanced',
  savedProfiles: loadSavedProfiles(),
  pendingRequestId: 0,
  areaUnit: 'ha',
  downloadUrls: new Map(),
}

const methodPalette = {
  observed: '#c35b2d',
  connectA: '#0f7b6c',
  connectB: '#b33f62',
  clusterHull: '#1d4ed8',
  grid: '#8860d0',
}

const fileInput = document.querySelector('#file-input')
const runButton = document.querySelector('#run-all')
const saveProfileButton = document.querySelector('#save-profile')
const statusEl = document.querySelector('#status')
const datasetSummaryEl = document.querySelector('#dataset-summary')
const resultsListEl = document.querySelector('#results-list')
const legendEl = document.querySelector('#layer-legend')
const presetListEl = document.querySelector('#preset-list')
const savedProfilesEl = document.querySelector('#saved-profiles')
const areaUnitEl = document.querySelector('#area-unit')

const worker = new Worker(new URL('./calculation-worker.js', import.meta.url), {
  type: 'module',
})

const map = L.map('map', { preferCanvas: true }).setView([-6.0, -70.5], 6)

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap contributors',
}).addTo(map)

const sourceLayer = L.geoJSON([], {
  pointToLayer: (_, latlng) =>
    L.circleMarker(latlng, {
      radius: 3,
      color: '#111827',
      weight: 1,
      fillColor: '#f7f3ea',
      fillOpacity: 0.8,
    }),
})
sourceLayer.addTo(map)

const overlayLayer = L.geoJSON([], {
  style: feature => {
    const layerId = feature?.properties?.layerId || state.currentLayerId
    const color = methodPalette[layerId] || '#1d4ed8'
    return {
      color,
      weight: 2,
      opacity: 0.95,
      fillColor: color,
      fillOpacity: 0.18,
    }
  },
})
overlayLayer.addTo(map)

fileInput.addEventListener('change', async event => {
  const file = event.target.files?.[0]
  if (!file) return
  const text = await file.text()
  loadGeoJSON(text, file.name)
})

runButton.addEventListener('click', () => {
  void calculateAll()
})

saveProfileButton.addEventListener('click', () => {
  saveCurrentProfile()
})

for (const field of PARAM_FIELDS) {
  document.getElementById(field).addEventListener('input', () => {
    state.activePresetId = 'custom'
    renderProfiles()
  })
}

areaUnitEl.addEventListener('change', event => {
  state.areaUnit = event.target.value
  renderResults()
})

worker.addEventListener('message', event => {
  const { type, requestId, message, result } = event.data || {}
  if (requestId !== state.pendingRequestId) return

  if (type === 'progress') {
    setStatus(message)
    return
  }

  if (type === 'error') {
    runButton.disabled = false
    setStatus(`Calculation failed: ${message}`)
    return
  }

  if (type === 'result') {
    state.results = [...state.results, result]
    if (!state.currentLayerId) {
      state.currentLayerId = result.id
    }
    renderResults()
    renderLegend()
    if (state.currentLayerId === result.id) {
      showResultOnMap(result.id)
    }
    return
  }

  if (type === 'done') {
    runButton.disabled = false
    setStatus('Finished. Compare methods, inspect geometry on the map, or export GeoJSON.')
  }
})

renderProfiles()

function getParams() {
  return {
    observedBufferMeters: readNumber('observedBufferMeters'),
    connectivity10Km: readNumber('connectivity10Km'),
    connectivity30Km: readNumber('connectivity30Km'),
    clusterDistanceKm: readNumber('clusterDistanceKm'),
    hullMaxEdgeKm: readNumber('hullMaxEdgeKm'),
    hullFallbackBufferKm: readNumber('hullFallbackBufferKm'),
    gridCellKm: readNumber('gridCellKm'),
  }
}

function readNumber(id) {
  return Number(document.getElementById(id).value)
}

function setStatus(text) {
  statusEl.textContent = text
}

function loadGeoJSON(text, sourceName) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    setStatus('The selected file is not valid JSON.')
    return
  }

  const points = extractPoints(parsed)
  if (!points.features.length) {
    setStatus('No point features found. This app currently expects GeoJSON points.')
    runButton.disabled = true
    return
  }

  state.sourceName = sourceName
  state.points = points
  resetResultsState()
  state.results = []
  renderResults()
  renderLegend()
  sourceLayer.clearLayers()
  sourceLayer.addData(points)
  overlayLayer.clearLayers()

  const bbox = turf.bbox(points)
  map.fitBounds([
    [bbox[1], bbox[0]],
    [bbox[3], bbox[2]],
  ], { padding: [24, 24] })

  datasetSummaryEl.textContent = `${sourceName} • ${points.features.length} point features`
  runButton.disabled = false
  setStatus('Dataset loaded. Adjust parameters and run the calculations.')
}

async function calculateAll() {
  if (!state.points) return

  const params = getParams()

  runButton.disabled = true
  state.pendingRequestId += 1
  resetResultsState()
  renderResults()
  renderLegend()
  overlayLayer.clearLayers()
  setStatus('Sending calculation job to background worker...')
  worker.postMessage({
    type: 'calculate',
    requestId: state.pendingRequestId,
    points: state.points,
    params,
  })
}

function renderResults() {
  if (!state.results.length) {
    resultsListEl.innerHTML = `<p class="empty">No calculated outputs yet.</p>`
    return
  }

  resultsListEl.innerHTML = ''
  for (const result of state.results) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `result-card${result.id === state.currentLayerId ? ' is-active' : ''}`
    button.innerHTML = `
      <div class="result-card-head">
        <span class="swatch" style="--swatch:${methodPalette[result.id] || '#1d4ed8'}"></span>
        <strong>${escapeHtml(result.label)}</strong>
      </div>
      <p>${escapeHtml(result.description)}</p>
      <div class="result-area">
        <span class="result-area-label">${escapeHtml(getAreaUnitLabel(state.areaUnit))}</span>
        <strong class="result-area-value">${formatAreaValue(result.areaM2, state.areaUnit)}</strong>
      </div>
      <div class="result-actions">
        <span class="inline-meta">${formatMetadata(result.metadata)}</span>
        <a class="download" href="${makeDownloadHref(result)}" download="${downloadName(result.id)}">Export GeoJSON</a>
      </div>
    `
    button.addEventListener('click', () => {
      state.currentLayerId = result.id
      renderResults()
      renderLegend()
      showResultOnMap(result.id)
    })
    resultsListEl.appendChild(button)
  }
}

function renderLegend() {
  if (!state.currentLayerId) {
    legendEl.innerHTML = '<span>Select a result to preview it.</span>'
    return
  }

  const result = state.results.find(item => item.id === state.currentLayerId)
  legendEl.innerHTML = `
    <span class="legend-chip">
      <span class="swatch" style="--swatch:${methodPalette[state.currentLayerId]}"></span>
      ${escapeHtml(result.label)}
    </span>
  `
}

function showResultOnMap(resultId) {
  const result = state.results.find(item => item.id === resultId)
  if (!result) return

  overlayLayer.clearLayers()
  overlayLayer.addData(result.previewFeatureCollection || result.featureCollection)

  const bbox = turf.bbox(result.previewFeatureCollection || result.featureCollection)
  if (bbox.every(Number.isFinite)) {
    map.fitBounds([
      [bbox[1], bbox[0]],
      [bbox[3], bbox[2]],
    ], { padding: [24, 24] })
  }
}

function makeDownloadHref(result) {
  if (state.downloadUrls.has(result.id)) {
    return state.downloadUrls.get(result.id)
  }

  const blob = new Blob([JSON.stringify(result.featureCollection, null, 2)], { type: 'application/geo+json' })
  const url = URL.createObjectURL(blob)
  state.downloadUrls.set(result.id, url)
  return url
}

function downloadName(id) {
  const stem = state.sourceName.replace(/\.[^.]+$/, '') || 'coverage'
  return `${stem}_${id}.geojson`
}

function formatArea(value, digits) {
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  }).format(value)
}

function formatAreaValue(areaM2, unit) {
  if (unit === 'm2') return formatArea(areaM2, 0)
  if (unit === 'km2') return formatArea(areaM2 / 1_000_000, 2)
  return formatArea(areaM2 / 10_000, 2)
}

function getAreaUnitLabel(unit) {
  if (unit === 'm2') return 'Area in m²'
  if (unit === 'km2') return 'Area in km²'
  return 'Area in ha'
}

function formatMetadata(metadata) {
  return Object.entries(metadata)
    .map(([key, value]) => `${humanizeKey(key)}: ${value}`)
    .join(' • ')
}

function humanizeKey(key) {
  return key.replace(/([A-Z])/g, ' $1').replace(/^./, char => char.toUpperCase())
}

function renderProfiles() {
  presetListEl.innerHTML = BUILT_IN_PRESETS.map(preset => `
    <button type="button" class="preset-card${state.activePresetId === preset.id ? ' is-active' : ''}" data-preset-id="${preset.id}">
      <strong>${escapeHtml(preset.label)}</strong>
      <span>${escapeHtml(preset.description)}</span>
    </button>
  `).join('')

  for (const button of presetListEl.querySelectorAll('[data-preset-id]')) {
    button.addEventListener('click', () => {
      applyProfile(button.dataset.presetId, BUILT_IN_PRESETS.find(preset => preset.id === button.dataset.presetId))
    })
  }

  if (!state.savedProfiles.length) {
    savedProfilesEl.innerHTML = '<p class="saved-empty">No saved custom profiles yet.</p>'
    return
  }

  savedProfilesEl.innerHTML = `
    <div class="saved-head">
      <h3>Saved</h3>
    </div>
    <div class="saved-profile-list">
      ${state.savedProfiles.map(profile => `
        <div class="saved-profile${state.activePresetId === profile.id ? ' is-active' : ''}">
          <button type="button" class="saved-profile-main" data-saved-id="${profile.id}">
            <strong>${escapeHtml(profile.label)}</strong>
            <span>${escapeHtml(profile.description || 'Custom profile')}</span>
          </button>
          <button type="button" class="saved-profile-delete" data-delete-id="${profile.id}" aria-label="Delete ${escapeHtml(profile.label)}">Delete</button>
        </div>
      `).join('')}
    </div>
  `

  for (const button of savedProfilesEl.querySelectorAll('[data-saved-id]')) {
    button.addEventListener('click', () => {
      applyProfile(button.dataset.savedId, state.savedProfiles.find(profile => profile.id === button.dataset.savedId))
    })
  }

  for (const button of savedProfilesEl.querySelectorAll('[data-delete-id]')) {
    button.addEventListener('click', () => {
      deleteProfile(button.dataset.deleteId)
    })
  }
}

function applyProfile(profileId, profile) {
  if (!profile) return
  for (const field of PARAM_FIELDS) {
    const input = document.getElementById(field)
    input.value = profile.values[field]
  }
  state.activePresetId = profileId
  renderProfiles()
  setStatus(`Applied profile: ${profile.label}`)
}

function saveCurrentProfile() {
  const label = window.prompt('Profile name')
  if (!label) return
  const description = window.prompt('Short description (optional)') || ''
  const profile = {
    id: `saved-${Date.now()}`,
    label,
    description,
    values: getParams(),
  }
  state.savedProfiles = [profile, ...state.savedProfiles]
  persistProfiles()
  state.activePresetId = profile.id
  renderProfiles()
  setStatus(`Saved profile: ${label}`)
}

function deleteProfile(profileId) {
  state.savedProfiles = state.savedProfiles.filter(profile => profile.id !== profileId)
  persistProfiles()
  if (state.activePresetId === profileId) state.activePresetId = 'custom'
  renderProfiles()
  setStatus('Deleted saved profile.')
}

function loadSavedProfiles() {
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(profile => profile && profile.id && profile.label && profile.values)
  } catch {
    return []
  }
}

function persistProfiles() {
  window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(state.savedProfiles))
}

function resetResultsState() {
  for (const url of state.downloadUrls.values()) {
    URL.revokeObjectURL(url)
  }
  state.downloadUrls.clear()
  state.results = []
  state.currentLayerId = null
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
