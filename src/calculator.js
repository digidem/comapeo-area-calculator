import * as turf from '@turf/turf'
import polygonClipping from 'polygon-clipping'

export function extractPoints(geojson) {
  if (geojson.type === 'FeatureCollection') {
    return turf.featureCollection(
      geojson.features
        .filter(feature => feature?.geometry)
        .flatMap(feature => explodePointFeature(feature))
    )
  }

  if (geojson.type === 'Feature') {
    return turf.featureCollection(explodePointFeature(geojson))
  }

  if (geojson.type === 'Point' || geojson.type === 'MultiPoint') {
    return turf.featureCollection(explodePointFeature({ type: 'Feature', properties: {}, geometry: geojson }))
  }

  return turf.featureCollection([])
}

export async function calculateAllMethods(points, params, onProgress = () => {}) {
  return [
    {
      progress: 'Calculating observed footprint...',
      run: () => buildObservedResult(points, params.observedBufferMeters),
    },
    {
      progress: `Calculating ${params.connectivity10Km} km connectivity...`,
      run: () => buildConnectivityResult('connectA', `${params.connectivity10Km} km connectivity`, points, params.connectivity10Km),
    },
    {
      progress: `Calculating ${params.connectivity30Km} km connectivity...`,
      run: () => buildConnectivityResult('connectB', `${params.connectivity30Km} km connectivity`, points, params.connectivity30Km),
    },
    {
      progress: 'Calculating cluster + concave hull...',
      run: () => buildClusterHullResult(points, params),
    },
    {
      progress: 'Calculating occupied grid...',
      run: () => buildGridResult(points, params.gridCellKm),
    },
  ]
}

function explodePointFeature(feature) {
  const geometry = feature.geometry
  if (!geometry) return []
  if (geometry.type === 'Point') return [feature]
  if (geometry.type === 'MultiPoint') {
    return geometry.coordinates.map((coordinates, index) => ({
      type: 'Feature',
      properties: {
        ...feature.properties,
        multipointIndex: index,
      },
      geometry: {
        type: 'Point',
        coordinates,
      },
    }))
  }
  return []
}

function buildObservedResult(points, bufferMeters) {
  const radiusKm = bufferMeters / 1000
  const geometry = buildBufferedUnionGeometry(points, radiusKm)
  return resultFromGeometry({
    id: 'observed',
    label: `${bufferMeters} m observed footprint`,
    description: 'Buffers each point and dissolves all overlaps.',
    geometry,
    metadata: {
      pointCount: points.features.length,
      bufferMeters,
    },
  })
}

function buildConnectivityResult(id, label, points, connectDistanceKm) {
  const radiusKm = connectDistanceKm / 2
  const geometry = buildBufferedUnionGeometry(points, radiusKm)
  return resultFromGeometry({
    id,
    label,
    description: `Implements the rule "points within ${connectDistanceKm} km connect" using dissolved ${radiusKm} km buffers.`,
    geometry,
    metadata: {
      pointCount: points.features.length,
      connectDistanceKm,
      radiusKm,
    },
  })
}

function buildClusterHullResult(points, params) {
  const clustered = turf.clustersDbscan(points, params.clusterDistanceKm, {
    units: 'kilometers',
    minPoints: 1,
  })

  const groups = new Map()
  clustered.features.forEach((feature, index) => {
    const clusterId = getClusterId(feature, index)
    if (!groups.has(clusterId)) groups.set(clusterId, [])
    groups.get(clusterId).push(feature)
  })

  const hullGeometries = []
  for (const [clusterId, features] of groups.entries()) {
    const fc = turf.featureCollection(features)
    let geometry = null

    if (features.length >= 3) {
      const hull = turf.concave(fc, {
        maxEdge: params.hullMaxEdgeKm,
        units: 'kilometers',
      })
      geometry = hull?.geometry || null
    }

    if (!geometry) {
      geometry = unionPolygons(
        features.map(feature =>
          turf.buffer(feature, params.hullFallbackBufferKm, { units: 'kilometers' }).geometry
        )
      )
    }

    if (!geometry) {
      throw new Error(`Cluster ${clusterId} did not produce a polygon`)
    }

    hullGeometries.push(geometry)
  }

  const geometry = unionPolygons(hullGeometries)
  return resultFromGeometry({
    id: 'clusterHull',
    label: `${params.clusterDistanceKm} km clusters + concave hull`,
    description: `Clusters points with DBSCAN at ${params.clusterDistanceKm} km, then applies a concave hull with ${params.hullMaxEdgeKm} km max edge. Small clusters fall back to buffered islands.`,
    geometry,
    metadata: {
      pointCount: points.features.length,
      clusterCount: groups.size,
      clusterDistanceKm: params.clusterDistanceKm,
      hullMaxEdgeKm: params.hullMaxEdgeKm,
      hullFallbackBufferKm: params.hullFallbackBufferKm,
    },
  })
}

function buildBufferedUnionGeometry(points, radiusKm) {
  const groups = groupPointsByOverlap(points, radiusKm * 2)
  const geometries = []

  for (const features of groups.values()) {
    if (features.length === 1) {
      geometries.push(bufferPointFeature(features[0], radiusKm))
      continue
    }

    const buffered = features.map(feature => bufferPointFeature(feature, radiusKm))
    geometries.push(unionPolygons(buffered))
  }

  return fromPolygonClippingGeometry(mergePolygonSets(geometries))
}

function buildGridResult(points, gridCellKm) {
  const bbox = turf.bbox(points)
  const [minLng, minLat, maxLng, maxLat] = bbox
  const minXY = projectMercator(minLng, minLat)
  const maxXY = projectMercator(maxLng, maxLat)
  const cellSizeMeters = gridCellKm * 1000
  const occupiedByCell = new Map()

  for (const feature of points.features) {
    const coordinates = feature.geometry?.coordinates
    if (!Array.isArray(coordinates)) continue

    const [lng, lat] = coordinates
    const { x, y } = projectMercator(lng, lat)
    const col = Math.max(0, Math.floor((x - minXY.x) / cellSizeMeters))
    const row = Math.max(0, Math.floor((y - minXY.y) / cellSizeMeters))
    const key = `${col}:${row}`
    occupiedByCell.set(key, (occupiedByCell.get(key) || 0) + 1)
  }

  const occupied = Array.from(occupiedByCell.entries(), ([key, pointCount]) => {
    const [col, row] = key.split(':').map(Number)
    const x0 = minXY.x + (col * cellSizeMeters)
    const y0 = minXY.y + (row * cellSizeMeters)
    const x1 = Math.min(x0 + cellSizeMeters, maxXY.x)
    const y1 = Math.min(y0 + cellSizeMeters, maxXY.y)
    return turf.polygon([[
      unprojectMercator(x0, y0),
      unprojectMercator(x1, y0),
      unprojectMercator(x1, y1),
      unprojectMercator(x0, y1),
      unprojectMercator(x0, y0),
    ]], { pointCount })
  })

  if (!occupied.length) {
    throw new Error('No occupied cells were found for the current grid size')
  }

  return {
    id: 'grid',
    label: `${gridCellKm} km occupied grid`,
    description: `Marks every ${gridCellKm} km square containing at least one point.`,
    featureCollection: turf.featureCollection(
      occupied.map(feature => ({
        ...feature,
        properties: {
          ...feature.properties,
          layerId: 'grid',
        },
      }))
    ),
    previewFeatureCollection: turf.featureCollection(
      occupied.map(feature => ({
        ...feature,
        properties: {
          ...feature.properties,
          layerId: 'grid',
        },
      }))
    ),
    areaM2: occupied.reduce((total, cell) => total + turf.area(cell), 0),
    metadata: {
      occupiedCells: occupied.length,
      gridCellKm,
      pointCount: points.features.length,
    },
  }
}

function getClusterId(feature, index) {
  const props = feature.properties || {}
  if (Number.isInteger(props.cluster)) return props.cluster
  if (typeof props.cluster === 'number') return props.cluster
  return `noise-${index}`
}

function resultFromGeometry({ id, label, description, geometry, metadata }) {
  const feature = {
    type: 'Feature',
    properties: {
      layerId: id,
      ...metadata,
    },
    geometry,
  }

  return {
    id,
    label,
    description,
    featureCollection: turf.featureCollection([feature]),
    previewFeatureCollection: turf.featureCollection([buildPreviewFeature(feature)]),
    areaM2: turf.area(feature),
    metadata,
  }
}

function buildPreviewFeature(feature) {
  if (!feature?.geometry) return feature

  try {
    const simplified = turf.simplify(feature, {
      tolerance: 0.005,
      highQuality: false,
      mutate: false,
    })
    return simplified || feature
  } catch {
    return feature
  }
}

function unionPolygons(geometries) {
  if (!geometries.length) return null
  return fromPolygonClippingGeometry(mergePolygonSets(geometries))
}

function mergePolygonSets(geometries) {
  const queue = geometries
    .filter(Boolean)
    .map(geometry => toPolygonClippingGeometry(geometry))

  if (!queue.length) return null

  while (queue.length > 1) {
    const nextQueue = []
    for (let index = 0; index < queue.length; index += 2) {
      const left = queue[index]
      const right = queue[index + 1]
      nextQueue.push(right ? polygonClipping.union(left, right) : left)
    }
    queue.splice(0, queue.length, ...nextQueue)
  }

  return queue[0]
}

function toPolygonClippingGeometry(geometry) {
  if (!geometry) throw new Error('Missing geometry for union')
  if (geometry.type === 'Polygon') return [geometry.coordinates]
  if (geometry.type === 'MultiPolygon') return geometry.coordinates
  throw new Error(`Unsupported geometry type for union: ${geometry.type}`)
}

function fromPolygonClippingGeometry(geometry) {
  if (!geometry?.length) throw new Error('Union did not produce a polygon')
  if (geometry.length === 1) {
    return {
      type: 'Polygon',
      coordinates: geometry[0],
    }
  }
  return {
    type: 'MultiPolygon',
    coordinates: geometry,
  }
}

function projectMercator(lng, lat) {
  const earthRadius = 6378137
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat))
  const x = earthRadius * degreesToRadians(lng)
  const y = earthRadius * Math.log(Math.tan((Math.PI / 4) + (degreesToRadians(clampedLat) / 2)))
  return { x, y }
}

function unprojectMercator(x, y) {
  const earthRadius = 6378137
  const lng = radiansToDegrees(x / earthRadius)
  const lat = radiansToDegrees((2 * Math.atan(Math.exp(y / earthRadius))) - (Math.PI / 2))
  return [lng, lat]
}

function degreesToRadians(value) {
  return value * (Math.PI / 180)
}

function radiansToDegrees(value) {
  return value * (180 / Math.PI)
}

function groupPointsByOverlap(points, connectDistanceKm) {
  const clustered = turf.clustersDbscan(points, connectDistanceKm, {
    units: 'kilometers',
    minPoints: 1,
  })

  const groups = new Map()
  clustered.features.forEach((feature, index) => {
    const clusterId = getClusterId(feature, index)
    if (!groups.has(clusterId)) groups.set(clusterId, [])
    groups.get(clusterId).push(feature)
  })

  return groups
}

function bufferPointFeature(feature, radiusKm) {
  return turf.buffer(feature, radiusKm, {
    units: 'kilometers',
    steps: 4,
  }).geometry
}
