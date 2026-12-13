import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APILoadingStatus,
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import type { Ambulance, Hospital, Incident, SafeRouteAssignment } from '../types';

interface Props {
  ambulances: Ambulance[];
  hospitals: Hospital[];
  incidents: Incident[];
  assignments: SafeRouteAssignment[];
}

type SelectedItem =
  | { kind: 'incident'; item: Incident; marker: google.maps.marker.AdvancedMarkerElement }
  | { kind: 'ambulance'; item: Ambulance; marker: google.maps.marker.AdvancedMarkerElement }
  | { kind: 'hospital'; item: Hospital; marker: google.maps.marker.AdvancedMarkerElement };

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();

interface AdvancedMarkerWithRefProps {
  position: { lat: number; lng: number };
  title: string;
  zIndex?: number;
  onMarkerClick: (marker: google.maps.marker.AdvancedMarkerElement) => void;
  children: React.ReactNode;
}

function AdvancedMarkerWithRef({
  position,
  title,
  zIndex,
  onMarkerClick,
  children,
}: AdvancedMarkerWithRefProps) {
  const [markerRef, marker] = useAdvancedMarkerRef();

  return (
    <AdvancedMarker
      ref={markerRef}
      position={position}
      title={title}
      zIndex={zIndex}
      onClick={() => {
        if (marker) {
          onMarkerClick(marker);
        }
      }}
    >
      {children}
    </AdvancedMarker>
  );
}

function RouteOverlays({
  assignments,
  fitKey,
  points,
}: {
  assignments: SafeRouteAssignment[];
  fitKey: string;
  points: Array<[number, number]>;
}) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const coreLib = useMapsLibrary('core');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const lastFitKeyRef = useRef<string>('');

  const routeSignature = useMemo(
    () =>
      assignments
        .map(
          (a) =>
            `${a.assignment_id}:${a.is_fallback ? 1 : 0}:${(a.route_geometry || [])
              .map(([lat, lng]) => `${lat.toFixed(4)},${lng.toFixed(4)}`)
              .join(';')}`,
        )
        .join('|'),
    [assignments],
  );

  useEffect(() => {
    if (!map || !mapsLib) return;

    for (const line of polylinesRef.current) {
      line.setMap(null);
    }
    polylinesRef.current = [];

    for (const route of assignments) {
      const path = (route.route_geometry || []).map(([lat, lng]) => ({ lat, lng }));
      if (path.length < 2) continue;
      const line = new mapsLib.Polyline({
        path,
        map,
        geodesic: true,
        strokeColor: route.is_fallback ? '#d97706' : '#2563eb',
        strokeOpacity: 0.9,
        strokeWeight: 4,
      });
      polylinesRef.current.push(line);
    }

    return () => {
      for (const line of polylinesRef.current) {
        line.setMap(null);
      }
      polylinesRef.current = [];
    };
  }, [map, mapsLib, routeSignature, assignments]);

  useEffect(() => {
    if (!map || !coreLib || points.length === 0 || lastFitKeyRef.current === fitKey) return;
    lastFitKeyRef.current = fitKey;
    const bounds = new coreLib.LatLngBounds();
    for (const [lat, lng] of points) {
      bounds.extend({ lat, lng });
    }
    if (points.length === 1) {
      map.setCenter({ lat: points[0][0], lng: points[0][1] });
      map.setZoom(14);
    } else {
      map.fitBounds(bounds, 48);
    }
  }, [map, coreLib, fitKey, points]);

  return null;
}

function LiveGoogleMapCanvas({
  ambulances,
  hospitals,
  incidents,
  assignments,
  points,
  onFallbackToGrid,
}: Props & { points: Array<[number, number]>; onFallbackToGrid: () => void }) {
  const status = useApiLoadingStatus();
  const [selected, setSelected] = useState<SelectedItem | null>(null);

  const activeIncidents = useMemo(
    () => incidents.filter((i) => i.status !== 'RESOLVED' && i.status !== 'CANCELLED'),
    [incidents],
  );

  const defaultCenter = useMemo(() => {
    if (activeIncidents[0]) {
      return { lat: activeIncidents[0].latitude, lng: activeIncidents[0].longitude };
    }
    if (hospitals[0] && (hospitals[0].latitude !== 0 || hospitals[0].longitude !== 0)) {
      return { lat: hospitals[0].latitude, lng: hospitals[0].longitude };
    }
    if (ambulances[0] && (ambulances[0].latitude !== 0 || ambulances[0].longitude !== 0)) {
      return { lat: ambulances[0].latitude, lng: ambulances[0].longitude };
    }
    return { lat: 20.5937, lng: 78.9629 };
  }, [activeIncidents, hospitals, ambulances]);

  const fitKey = useMemo(
    () => points.map(([lat, lng]) => `${lat.toFixed(3)},${lng.toFixed(3)}`).join('|'),
    [points],
  );

  const handleCloseInfo = useCallback(() => setSelected(null), []);

  if (status === APILoadingStatus.FAILED || status === APILoadingStatus.AUTH_FAILURE) {
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
        <div className="font-semibold">Live Google Map unavailable right now.</div>
        <p className="mt-1">Check network connectivity or Maps API quota. Showing schematic fallback option.</p>
        <button
          type="button"
          onClick={onFallbackToGrid}
          className="mt-2 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
        >
          Switch to Schematic Coordinate Grid
        </button>
      </div>
    );
  }

  return (
    <div className="relative h-80 w-full overflow-hidden rounded-md border border-slate-200 bg-slate-100">
      <GoogleMap
        mapId="DEMO_MAP_ID"
        defaultCenter={defaultCenter}
        defaultZoom={points.length > 0 ? 13 : 4}
        gestureHandling="greedy"
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        style={{ width: '100%', height: '320px' }}
      >
        <RouteOverlays assignments={assignments} fitKey={fitKey} points={points} />

        {hospitals.map((h) => (
          <AdvancedMarkerWithRef
            key={h.hospital_id}
            position={{ lat: h.latitude, lng: h.longitude }}
            title={`${h.hospital_id}: ${h.name}`}
            zIndex={10}
            onMarkerClick={(marker) => setSelected({ kind: 'hospital', item: h, marker })}
          >
            <div className="flex items-center gap-1 rounded-md border border-white bg-emerald-600 px-2 py-1 text-[10px] font-bold text-white shadow">
              <span>H</span>
              <span className="max-w-[90px] truncate">{h.hospital_id}</span>
            </div>
          </AdvancedMarkerWithRef>
        ))}

        {ambulances.map((a) => (
          <AdvancedMarkerWithRef
            key={a.ambulance_id}
            position={{ lat: a.latitude, lng: a.longitude }}
            title={`${a.ambulance_id}: ${a.callsign}`}
            zIndex={20}
            onMarkerClick={(marker) => setSelected({ kind: 'ambulance', item: a, marker })}
          >
            <div
              className={`flex items-center gap-1 rounded-md border border-white px-2 py-1 text-[10px] font-bold text-white shadow ${
                a.status === 'OFFLINE' ? 'bg-slate-600' : 'bg-blue-600'
              }`}
            >
              <span>AMB</span>
              <span>{a.ambulance_id}</span>
            </div>
          </AdvancedMarkerWithRef>
        ))}

        {activeIncidents.map((inc) => (
          <AdvancedMarkerWithRef
            key={inc.incident_id}
            position={{ lat: inc.latitude, lng: inc.longitude }}
            title={`${inc.incident_id} (${inc.priority})`}
            zIndex={30}
            onMarkerClick={(marker) => setSelected({ kind: 'incident', item: inc, marker })}
          >
            <div className="flex items-center gap-1 rounded-md border border-white bg-red-600 px-2 py-1 text-[10px] font-bold text-white shadow">
              <span>SOS</span>
              <span>{inc.incident_id.slice(-6)}</span>
            </div>
          </AdvancedMarkerWithRef>
        ))}

        {selected && (
          <InfoWindow anchor={selected.marker} pixelOffset={[0, -4]} onCloseClick={handleCloseInfo}>
            <div className="max-w-[230px] p-1 text-xs text-slate-800">
              {selected.kind === 'hospital' && (
                <>
                  <div className="font-semibold text-emerald-800">{selected.item.name}</div>
                  <div className="mt-0.5 text-[11px] text-slate-600">{selected.item.address}</div>
                  <div className="mt-1 font-mono text-[11px]">
                    {selected.item.readiness} · ED {selected.item.ed_status} · ICU {selected.item.icu_available} · Beds{' '}
                    {selected.item.available_beds}
                  </div>
                </>
              )}
              {selected.kind === 'ambulance' && (
                <>
                  <div className="font-semibold text-blue-800">
                    {selected.item.ambulance_id} ({selected.item.callsign})
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-600">
                    Driver: {selected.item.driver_name} · {selected.item.ambulance_type}
                  </div>
                  <div className="mt-1 font-mono text-[11px]">Status: {selected.item.status}</div>
                </>
              )}
              {selected.kind === 'incident' && (
                <>
                  <div className="font-semibold text-red-700">
                    {selected.item.incident_id} ({selected.item.priority})
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-600">
                    Status: {selected.item.status} · Unit: {selected.item.assigned_ambulance_id || 'Searching'}
                  </div>
                  {selected.item.notes && <div className="mt-1 text-[11px] text-slate-700">{selected.item.notes}</div>}
                </>
              )}
            </div>
          </InfoWindow>
        )}
      </GoogleMap>
    </div>
  );
}

function SchematicGridFallback({ ambulances, hospitals, incidents, assignments }: Props) {
  const width = 680;
  const height = 270;

  const points: Array<[number, number]> = [
    ...ambulances.map((a) => [a.latitude, a.longitude] as [number, number]),
    ...hospitals.map((h) => [h.latitude, h.longitude] as [number, number]),
    ...incidents.map((i) => [i.latitude, i.longitude] as [number, number]),
    ...assignments.flatMap((a) => a.route_geometry || []),
  ];

  let minLat = Math.min(...points.map((p) => p[0]));
  let maxLat = Math.max(...points.map((p) => p[0]));
  let minLon = Math.min(...points.map((p) => p[1]));
  let maxLon = Math.max(...points.map((p) => p[1]));

  const padLat = Math.max((maxLat - minLat) * 0.22, 0.012);
  const padLon = Math.max((maxLon - minLon) * 0.22, 0.012);
  minLat -= padLat;
  maxLat += padLat;
  minLon -= padLon;
  maxLon += padLon;

  const project = (lat: number, lon: number): [number, number] => {
    const x = 36 + ((lon - minLon) / (maxLon - minLon || 1)) * (width - 72);
    const y = 26 + (1 - (lat - minLat) / (maxLat - minLat || 1)) * (height - 52);
    return [x, y];
  };

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-72 w-full rounded-md border border-slate-200 bg-slate-50"
      role="img"
      aria-label="Projected positions of incidents, ambulances, hospitals, and routes"
    >
      {[0.25, 0.5, 0.75].map((ratio) => (
        <g key={ratio}>
          <line x1={width * ratio} y1={0} x2={width * ratio} y2={height} stroke="#e2e8f0" strokeWidth={1} />
          <line x1={0} y1={height * ratio} x2={width} y2={height * ratio} stroke="#e2e8f0" strokeWidth={1} />
        </g>
      ))}

      {assignments.map((route) => {
        const pts = (route.route_geometry || []).map(([lat, lon]) => project(lat, lon).join(',')).join(' ');
        if (!pts) return null;
        return (
          <polyline
            key={route.assignment_id}
            fill="none"
            stroke={route.is_fallback ? '#d97706' : '#2563eb'}
            strokeWidth={2.5}
            strokeDasharray={route.is_fallback ? '5 4' : undefined}
            points={pts}
          />
        );
      })}

      {hospitals.map((h) => {
        const [x, y] = project(h.latitude, h.longitude);
        return (
          <g key={h.hospital_id}>
            <rect
              x={x - 5}
              y={y - 5}
              width={10}
              height={10}
              transform={`rotate(45 ${x} ${y})`}
              fill="#059669"
              stroke="#ffffff"
              strokeWidth={1.5}
            />
            <text x={x + 9} y={y + 4} fontSize={10} fill="#065f46" fontWeight={600}>
              {h.hospital_id}
            </text>
          </g>
        );
      })}

      {ambulances.map((a) => {
        const [x, y] = project(a.latitude, a.longitude);
        return (
          <g key={a.ambulance_id}>
            <circle
              cx={x}
              cy={y}
              r={5.5}
              fill={a.status === 'OFFLINE' ? '#64748b' : '#2563eb'}
              stroke="#ffffff"
              strokeWidth={1.5}
            />
            <text x={x + 8} y={y - 6} fontSize={10} fill="#1e3a8a" fontWeight={600}>
              {a.ambulance_id}
            </text>
          </g>
        );
      })}

      {incidents
        .filter((i) => i.status !== 'RESOLVED' && i.status !== 'CANCELLED')
        .map((inc) => {
          const [x, y] = project(inc.latitude, inc.longitude);
          return (
            <g key={inc.incident_id}>
              <rect
                x={x - 5.5}
                y={y - 5.5}
                width={11}
                height={11}
                rx={2}
                fill="#dc2626"
                stroke="#ffffff"
                strokeWidth={1.5}
              />
              <text x={x + 9} y={y + 11} fontSize={10} fill="#991b1b" fontWeight={600}>
                {inc.incident_id}
              </text>
            </g>
          );
        })}
    </svg>
  );
}

export function RouteMapPanel({ ambulances, hospitals, incidents, assignments }: Props) {
  const hasMapsKey = Boolean(MAPS_API_KEY && MAPS_API_KEY !== 'MY_GOOGLE_MAPS_API_KEY');
  const [viewMode, setViewMode] = useState<'google' | 'grid'>(hasMapsKey ? 'google' : 'grid');

  const points: Array<[number, number]> = useMemo(
    () => [
      ...ambulances.map((a) => [a.latitude, a.longitude] as [number, number]),
      ...hospitals.map((h) => [h.latitude, h.longitude] as [number, number]),
      ...incidents.map((i) => [i.latitude, i.longitude] as [number, number]),
      ...assignments.flatMap((a) => a.route_geometry || []),
    ],
    [ambulances, hospitals, incidents, assignments],
  );

  if (points.length === 0) {
    return (
      <div className="flex h-56 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-sm text-slate-500">
        No coordinate telemetry available for the active organization.
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
        <div className="flex items-center gap-3">
          <span className="font-medium text-slate-900">
            {viewMode === 'google' && hasMapsKey
              ? 'Live Google Map (SafeRoute Dispatch)'
              : 'Coordinate Projection (Offline Fallback Grid)'}
          </span>
          {hasMapsKey && (
            <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setViewMode('google')}
                className={`rounded px-2 py-0.5 font-medium ${
                  viewMode === 'google' ? 'bg-slate-900 text-white' : 'text-slate-600'
                }`}
              >
                Google Map
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`rounded px-2 py-0.5 font-medium ${
                  viewMode === 'grid' ? 'bg-slate-900 text-white' : 'text-slate-600'
                }`}
              >
                Schematic
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-red-600" /> Incident
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-blue-600" /> Ambulance
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rotate-45 bg-emerald-600" /> Hospital
          </span>
        </div>
      </div>

      {viewMode === 'google' && hasMapsKey ? (
        <APIProvider apiKey={MAPS_API_KEY} libraries={['marker']} language="en" region="IN">
          <LiveGoogleMapCanvas
            ambulances={ambulances}
            hospitals={hospitals}
            incidents={incidents}
            assignments={assignments}
            points={points}
            onFallbackToGrid={() => setViewMode('grid')}
          />
        </APIProvider>
      ) : (
        <SchematicGridFallback
          ambulances={ambulances}
          hospitals={hospitals}
          incidents={incidents}
          assignments={assignments}
        />
      )}

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <span>Solid blue route: Live Google Routes / OSRM · Amber: Local road graph / Haversine fallback</span>
        <span className="font-mono tabular-nums">
          {incidents.filter((i) => i.status !== 'RESOLVED' && i.status !== 'CANCELLED').length} active ·{' '}
          {ambulances.length} units · {hospitals.length} hospitals
        </span>
      </div>
    </div>
  );
}
