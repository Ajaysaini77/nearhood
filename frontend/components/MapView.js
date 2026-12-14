"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";

const EMPTY_LIVE_VENDORS = [];
const CITY_CENTERS = {
  Meerut: [28.9845, 77.7064],
  Delhi: [28.6139, 77.209],
  Aligarh: [27.8974, 78.088],
};

const hasValidCoordinates = ({ lat, lng }) => Number.isFinite(lat)
  && Number.isFinite(lng)
  && lat >= -90 && lat <= 90
  && lng >= -180 && lng <= 180;

export default function MapView({
  liveVendors = EMPTY_LIVE_VENDORS,
  userLocation,
  selectedLiveVendor,
  city = "Meerut",
  focusLocation,
  pickedLocation,
  pickMode = false,
  onPickLocation,
  onSelectLiveVendor,
}) {
  const hostRef = useRef(null);
  const mapRef = useRef(null);
  const layersRef = useRef(null);
  const pickModeRef = useRef(pickMode);
  const onPickLocationRef = useRef(onPickLocation);
  const liveVendorsRef = useRef(liveVendors);
  const userInteractedRef = useRef(false);
  const lastViewKeyRef = useRef(null);
  const hasInitialFitRef = useRef(false);
  const initialPinCenteredRef = useRef(false);
  const [mapReady, setMapReady] = useState(false);
  pickModeRef.current = pickMode;
  onPickLocationRef.current = onPickLocation;
  liveVendorsRef.current = liveVendors;

  useEffect(() => {
    let map;
    let resizeTimeout;
    let resizeObserver;
    let mapContainer;
    const markUserInteraction = () => { userInteractedRef.current = true; };
    let mounted = true;
    import("leaflet").then(L => {
      if (!mounted || !hostRef.current || mapRef.current) return;
      map = L.map(hostRef.current).setView([28.9845, 77.7064], 14);
      map.on("click", event => {
        if (pickModeRef.current && onPickLocationRef.current) {
          userInteractedRef.current = true;
          onPickLocationRef.current({
            lat: event.latlng.lat,
            lng: event.latlng.lng,
          });
        }
      });
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        maxZoom: 19,
      }).addTo(map);
      mapRef.current = map;
      layersRef.current = L.layerGroup().addTo(map);
      mapContainer = map.getContainer();
      mapContainer.addEventListener("pointerdown", markUserInteraction);
      mapContainer.addEventListener("wheel", markUserInteraction, { passive: true });
      map.on("dragstart", markUserInteraction);
      resizeObserver = new ResizeObserver(() => map.invalidateSize({ pan: false }));
      resizeObserver.observe(hostRef.current);
      setMapReady(true);
      resizeTimeout = setTimeout(() => {
        if (mounted && mapRef.current === map) map.invalidateSize();
      }, 150);
    });
    return () => {
      mounted = false;
      clearTimeout(resizeTimeout);
      resizeObserver?.disconnect();
      mapContainer?.removeEventListener("pointerdown", markUserInteraction);
      mapContainer?.removeEventListener("wheel", markUserInteraction);
      if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; layersRef.current = null; }
    };
  }, []);

  useEffect(() => {
    if (!mapReady || !mapRef.current || !layersRef.current) return;
    import("leaflet").then(L => {
      if (!layersRef.current) return;
      layersRef.current.clearLayers();
      if (userLocation) {
        const accuracy = Number.isFinite(userLocation.accuracy) && userLocation.accuracy > 0
          ? ` ±${Math.round(userLocation.accuracy)} m`
          : "";
        L.marker([userLocation.lat, userLocation.lng], {
          icon: L.divIcon({
            className: "nearhood-user-location-icon",
            html: '<span class="nearhood-user-location-pin"><span></span></span>',
            iconSize: [32, 42],
            iconAnchor: [16, 40],
          }),
          keyboard: true,
          title: `Your device location${accuracy}`,
          zIndexOffset: 1000,
        })
          .bindTooltip(`Your location${accuracy}`, { direction: "top" })
          .addTo(layersRef.current);
        if (Number.isFinite(userLocation.accuracy) && userLocation.accuracy > 0) {
          L.circle([userLocation.lat, userLocation.lng], {
            radius: userLocation.accuracy,
            color: "#2563eb",
            weight: 1,
            fillColor: "#3b82f6",
            fillOpacity: 0.08,
          }).addTo(layersRef.current);
        }
      }
      if (pickedLocation && hasValidCoordinates(pickedLocation)) {
        L.circleMarker([pickedLocation.lat, pickedLocation.lng], {
          radius: 11,
          color: "#ffffff",
          weight: 3,
          fillColor: "#7c3aed",
          fillOpacity: 1,
        })
          .bindTooltip("Selected shop pin", { direction: "top" })
          .addTo(layersRef.current);
      }
      liveVendors.forEach(vendor => {
        if (!hasValidCoordinates(vendor)) return;
        L.circleMarker([vendor.lat, vendor.lng], {
          radius: 17,
          stroke: false,
          fillColor: "#16a34a",
          fillOpacity: 0.24,
        }).addTo(layersRef.current);
        if (Number.isFinite(vendor.accuracyMeters) && vendor.accuracyMeters > 0) {
          L.circle([vendor.lat, vendor.lng], {
            radius: vendor.accuracyMeters,
            color: "#16a34a",
            weight: 1,
            dashArray: "4 4",
            fillColor: "#22c55e",
            fillOpacity: 0.08,
            interactive: false,
          }).addTo(layersRef.current);
        }
        const marker = L.circleMarker([vendor.lat, vendor.lng], {
          radius: selectedLiveVendor?.vendorId === vendor.vendorId ? 12 : 10,
          color: "#ffffff",
          weight: 3,
          fillColor: "#16a34a",
          fillOpacity: 1,
        }).addTo(layersRef.current);
        const distLabel = vendor.distanceKm != null ? ` · ${vendor.distanceKm} km` : "";
        const preview = L.DomUtil.create("div", "vendor-marker-preview");
        const title = L.DomUtil.create("strong", "", preview);
        let accuracyLabel = "";
        if (Number.isFinite(vendor.accuracyMeters) && vendor.locationSource !== "shop_pin") {
          const reportedAccuracy = vendor.accuracyMeters >= 1000
            ? `${Math.round(vendor.accuracyMeters / 1000)} km`
            : `${Math.round(vendor.accuracyMeters)} m`;
          accuracyLabel = ` · reported ±${reportedAccuracy}`;
        }
        title.textContent = `LIVE${vendor.locationSource === "shop_pin" ? " · SHOP PIN" : accuracyLabel} · ${vendor.businessName}${distLabel}`;
        if (vendor.products?.length) {
          const list = L.DomUtil.create("div", "vendor-marker-products", preview);
          vendor.products.slice(0, 4).forEach(product => {
            const row = L.DomUtil.create("div", "", list);
            row.textContent = `${product.name} (${product.unit}) · ₹${product.sellingPrice}`;
          });
          if (vendor.products.length > 4) {
            const more = L.DomUtil.create("div", "vendor-marker-more", preview);
            more.textContent = `+${vendor.products.length - 4} more available`;
          }
        } else {
          const empty = L.DomUtil.create("div", "vendor-marker-products", preview);
          empty.textContent = "No in-stock items listed";
        }
        marker.bindTooltip(preview, { direction: "top", sticky: true, opacity: 0.98 });
        marker.on("click", () => onSelectLiveVendor(vendor));
      });
    });
  }, [mapReady, liveVendors, userLocation, selectedLiveVendor, onSelectLiveVendor, pickedLocation]);

  useEffect(() => {
    const map = mapRef.current;
    if (map) map.getContainer().style.cursor = pickMode ? "crosshair" : "";
  }, [mapReady, pickMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;

    const focusLat = focusLocation?.lat;
    const focusLng = focusLocation?.lng;
    const focusZoom = focusLocation?.zoom;
    const focusKey = focusLat == null || focusLng == null
      ? ""
      : `${focusLat}:${focusLng}:${focusZoom || ""}`;
    const viewKey = `${city}:${focusKey}`;
    const viewChanged = lastViewKeyRef.current !== viewKey;
    const points = liveVendorsRef.current.filter(hasValidCoordinates)
      .map(vendor => [vendor.lat, vendor.lng]);

    if (viewChanged) {
      const isFirstView = lastViewKeyRef.current === null;
      lastViewKeyRef.current = viewKey;
      userInteractedRef.current = false;

      if (focusLat != null && focusLng != null) {
        map.setView([focusLat, focusLng], focusZoom || 15);
        hasInitialFitRef.current = true;
        return;
      }

      if (city === "All cities") {
        if (isFirstView && points.length && !pickMode) {
          map.fitBounds(points, { padding: [36, 36], maxZoom: 12 });
          hasInitialFitRef.current = true;
        } else {
          map.setView([28.9845, 77.7064], 6);
          hasInitialFitRef.current = false;
        }
        return;
      }

      const center = CITY_CENTERS[city] || CITY_CENTERS.Meerut;
      if (isFirstView && points.length && !pickMode) {
        map.fitBounds(points, { padding: [36, 36], maxZoom: 14 });
        hasInitialFitRef.current = true;
      } else {
        map.setView(center, 12);
        hasInitialFitRef.current = false;
      }
      return;
    }

    if (points.length && !pickMode && !userInteractedRef.current && !hasInitialFitRef.current) {
      map.fitBounds(points, { padding: [36, 36], maxZoom: city === "All cities" ? 12 : 14 });
      hasInitialFitRef.current = true;
    }
  }, [mapReady, city, focusLocation, liveVendors, pickMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || !pickMode || !pickedLocation || !hasValidCoordinates(pickedLocation)) {
      if (!pickMode) initialPinCenteredRef.current = false;
      return;
    }

    const point = [pickedLocation.lat, pickedLocation.lng];
    if (!initialPinCenteredRef.current) {
      map.setView(point, Math.max(map.getZoom(), 16));
      initialPinCenteredRef.current = true;
    } else {
      map.panTo(point, { animate: true, duration: 0.25 });
    }
  }, [mapReady, pickMode, pickedLocation]);

  return <div ref={hostRef} className="h-full w-full" aria-label="Map showing live vendors"/>;
}
