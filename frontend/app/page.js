"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  ArrowLeft, ArrowRight, ChevronDown, Camera,
  Eye, EyeOff, ExternalLink, Home, LocateFixed, Map as MapIcon, MapPin,
  Mic, Moon, Navigation, Plus, KeyRound, Lock, LogOut, Search, ShoppingBasket,
  Square, Star, Sun, UserRound, X
} from "lucide-react";

const MapView = dynamic(() => import("../components/MapView"), { ssr: false });
const rawApi = (process.env.NEXT_PUBLIC_API_URL ?? "").trim();
const apiUrl = path => {
  if (rawApi === "/" || rawApi.toLowerCase() === "same-origin") {
    return path;
  }
  if (!rawApi && typeof window !== "undefined" && !["localhost", "127.0.0.1"].includes(window.location.hostname)) {
    return path;
  }
  const target = rawApi || "http://127.0.0.1:8000";
  const url = new URL(/^https?:\/\//i.test(target) ? target : `https://${target}`);
  if (typeof window !== "undefined" && ["localhost", "127.0.0.1"].includes(window.location.hostname)
      && ["localhost", "127.0.0.1"].includes(url.hostname)) {
    url.hostname = window.location.hostname;
  }
  return `${url.origin}${path}`;
};
const imageUrlForBrowser = imageUrl => imageUrl?.startsWith("/") ? apiUrl(imageUrl) : imageUrl || null;

/* ---------- constants (data that used to be repeated inside JSX) ---------- */
const itemMeta = {
  vendor: { icon: ShoppingBasket, tint: "#FCE7D5", color: "#C2410C" },
};
const TABS = [{ id: "home", label: "Home", icon: Home }, { id: "map", label: "Map", icon: MapIcon }, { id: "profile", label: "Profile", icon: UserRound }];
const LINKS = [["home", "Home"], ["map", "Map"], ["profile", "Profile"]];
const VENDOR_CATEGORIES = [
  "Food & beverages",
  "Groceries",
  "Health & wellness",
  "Home services",
  "Repair & maintenance",
  "Transport",
  "Tools & equipment",
  "Retail",
  "Education & skills",
  "Other",
];
const SEARCH_DICTIONARY = [
  "cafe", "chai", "cleaning", "electrician", "farmers market", "fruit",
  "groceries", "hardware", "health", "home repair", "mechanic", "mobile repair",
  "pharmacy", "plumber", "restaurant", "tailor", "tiffin", "vegetables",
];
const CITY_CENTERS = {
  Meerut: { lat: 28.9845, lng: 77.7064 },
  Delhi: { lat: 28.6139, lng: 77.209 },
};
const RADII = [1, 2, 5];
const MAX_VENDOR_GPS_ACCURACY_METERS = 100;
const MAX_BUYER_MAP_ACCURACY_METERS = 250000;
const MAX_VENDOR_FILTER_ACCURACY_METERS = 1000;
// Keep the initial Go Live attempt responsive. A desktop without a GPS provider
// often returns a coarse fix only; do not keep vendors waiting for 45 seconds.
const VENDOR_GPS_FIX_TIMEOUT_MS = 15000;
const imageInputModeFor = imageUrl => imageUrl && !imageUrl.includes("/uploads/product-images/") ? "url" : "file";
const sub = "muted mt-1 text-sm text-slate-500";
const authFetch = (path, body) => fetch(apiUrl(`/api/auth/${path}`), { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(body) });
const getGpsAccuracyError = (accuracy, requiredAccuracy = MAX_VENDOR_GPS_ACCURACY_METERS) => {
  const uncertainty = accuracy >= 1000
    ? `${Math.round(accuracy / 1000)} km`
    : `${Math.round(accuracy)} m`;
  const required = requiredAccuracy >= 1000
    ? `${requiredAccuracy / 1000} km`
    : `${requiredAccuracy} m`;
  const guidance = accuracy >= 10000
    ? "Windows is returning a network-level estimate, not GPS. Turn on Settings > Privacy & security > Location > Location services and Let desktop apps access your location; also allow Location for this site in your browser. Test in Windows Maps. If Maps is also inaccurate, use a GPS-equipped phone outdoors or share your saved shop pin."
    : "Move outdoors and wait for a better GPS fix.";
  return `Location is too approximate (about ±${uncertainty}; required ≤${required}). ${guidance}`;
};
const getGeolocationPermissionState = async () => {
  if (!navigator.permissions?.query) return null;
  try {
    const permission = await navigator.permissions.query({ name: "geolocation" });
    return permission.state;
  } catch (error) {
    if (error.name === "TypeError" || error.name === "NotSupportedError") return null;
    throw error;
  }
};
const getAccuratePosition = (geolocation, maxAccuracy, timeoutMs = 15000, acceptAnyAccuracy = false) => new Promise((resolve, reject) => {
  let watchId = null;
  let timer = null;
  let bestAccuracy = null;
  let settled = false;
  const finish = (callback, value) => {
    if (settled) return;
    settled = true;
    if (timer !== null) window.clearTimeout(timer);
    if (watchId !== null) geolocation.clearWatch(watchId);
    callback(value);
  };
  watchId = geolocation.watchPosition(position => {
    const accuracy = position.coords.accuracy;
    if (Number.isFinite(accuracy) && (bestAccuracy === null || accuracy < bestAccuracy)) {
      bestAccuracy = accuracy;
    }
    if (bestAccuracy !== null && (acceptAnyAccuracy || bestAccuracy <= maxAccuracy)) finish(resolve, position);
  }, error => {
    // A desktop without an OS location provider can report POSITION_UNAVAILABLE
    // immediately. Don't leave the vendor waiting for the full GPS timeout.
    if (error.code === 1 || ((error.code === 2 || error.code === 3) && bestAccuracy === null)) {
      finish(reject, error);
    }
  }, {
    enableHighAccuracy: true,
    maximumAge: 0,
    timeout: timeoutMs + 5000,
  });
  timer = window.setTimeout(() => {
    const error = new Error(bestAccuracy === null
      ? `No location fix was received within ${Math.round(timeoutMs / 1000)} seconds. On Windows, turn on Settings > Privacy & security > Location and allow desktop apps to access location. Also allow Location for this site in your browser. If this device cannot provide a precise fix, set your shop pin on the map and use “Share saved shop pin (not GPS)”.`
      : getGpsAccuracyError(bestAccuracy, maxAccuracy));
    finish(reject, error);
  }, timeoutMs);
});
const distanceInKm = (first, second) => {
  const radians = degrees => degrees * (Math.PI / 180);
  const latDelta = radians(second.lat - first.lat);
  const lngDelta = radians(second.lng - first.lng);
  const a = Math.sin(latDelta / 2) ** 2
    + Math.cos(radians(first.lat)) * Math.cos(radians(second.lat)) * Math.sin(lngDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};
const geolocationErrorMessage = error => {
  if (error.code === 1) return "Location permission is blocked. Allow it in your browser’s site settings and try again.";
  if (error.code === 2) return "Your device could not determine a location. On Windows, turn on Settings > Privacy & security > Location and allow desktop apps to access location. If no precise fix is available, set your shop pin on the map and use “Share saved shop pin (not GPS)”.";
  if (error.code === 3) return "Location lookup timed out. Allow Location for this site in your browser, turn on Windows Location services, then try near a window or outdoors. You can also use your saved shop pin instead of GPS.";
  return "Could not determine your location. Check your browser and device location settings.";
};

/* ---------- small components ---------- */
function ListingImage({ item, className }) {
  const [failedImage, setFailedImage] = useState("");
  const meta = itemMeta[item.type] || itemMeta.vendor;
  const Icon = meta.icon;
  return item.image && failedImage !== item.image
    ? <img src={item.image} alt="" onError={() => setFailedImage(item.image)} className={className} />
    : <div aria-hidden="true" className={`${className} flex items-center justify-center bg-slate-100 text-teal-800`}>
      <Icon size={32} />
    </div>;
}

function ProductCard({ item, onOpen }) {
  const productTitle = item.title.split(" · ").slice(0, 2).join(" · ");
  return <button onClick={() => onOpen(item)} className="surface product-tile group flex h-full w-full flex-col overflow-hidden rounded-2xl border border-slate-100 bg-white text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
    <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
      <ListingImage item={item} className="h-full w-full object-cover transition duration-300 group-hover:scale-105" />
    </div>
    <div className="flex flex-1 flex-col p-3 sm:p-4">
      <p className="line-clamp-2 min-h-10 text-sm font-bold leading-5 text-slate-800">{productTitle}</p>
      <p className="muted mt-1 truncate text-xs text-slate-500">{item.name}{item.city ? ` · ${item.city}` : ""}</p>
      <div className="mt-auto flex items-end justify-between gap-2 pt-3">
        <span className="text-sm font-black text-teal-800">{item.price}</span>
        <span className="flex items-center gap-1 text-xs font-bold text-teal-700">Details <ArrowRight size={13} /></span>
      </div>
    </div>
  </button>;
}

function catalogProductToItem(product) {
  const vendor = product.vendor || {};
  return {
    id: `product-${product.inventoryId || product.id}`,
    productId: product.id,
    inventoryId: product.inventoryId,
    categoryId: product.category?.id || null,
    name: vendor.businessName || product.brand || "Local vendor",
    type: "vendor",
    category: product.category?.name || "Local store",
    city: product.city || vendor.city || "Meerut",
    title: `${product.name} · ${product.unit} · ${product.deliveryEtaMins} min delivery`,
    description: product.description || `${product.name} (${product.unit}) — ₹${product.sellingPrice} (MRP ₹${product.mrp})`,
    price: `₹${product.sellingPrice}${product.discountPercent ? ` (${product.discountPercent}% off)` : ""}`,
    quantity: product.stockQuantity,
    distanceKm: null,
    image: imageUrlForBrowser(product.imageUrl),
    imageUrl: product.imageUrl || null,
    inventoryId: product.inventoryId,
    brand: product.brand || "",
    unit: product.unit || "",
    mrp: product.mrp,
    sellingPrice: product.sellingPrice,
    deliveryEtaMins: product.deliveryEtaMins,
    createdAt: product.createdAt || null,
    updatedAt: product.updatedAt || null,
  };
}

function vendorInventoryItemFromApi(product) {
  const item = catalogProductToItem(product);
  return {
    ...item,
    id: `saved-${product.inventoryId}`,
    title: product.name,
    category: product.category?.name || "Local store",
    categoryId: product.category?.id || null,
  };
}

function inventoryDraftToForm(draft) {
  return {
    category_id: draft.category_id ? String(draft.category_id) : "",
    name: draft.name || "",
    brand: draft.brand || "Unbranded",
    description: draft.description || "",
    unit: draft.unit || "",
    mrp: draft.mrp != null ? String(draft.mrp) : "",
    selling_price: draft.selling_price != null ? String(draft.selling_price) : "",
    quantity: draft.quantity != null ? String(draft.quantity) : "",
    image_url: "",
  };
}

function isInventoryDraftComplete(draft) {
  return Boolean(
    draft.name.trim()
    && draft.category_id
    && draft.unit.trim()
    && Number(draft.mrp) > 0
    && Number(draft.selling_price) > 0
    && Number(draft.selling_price) <= Number(draft.mrp)
    && draft.quantity !== ""
    && Number.isInteger(Number(draft.quantity))
    && Number(draft.quantity) >= 0
  );
}

function BottomNav({ active, setActive }) {
  return <nav className="surface fixed inset-x-0 bottom-0 z-30 grid grid-cols-3 border-t border-slate-200 bg-white/95 px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 backdrop-blur md:hidden">
    {TABS.map(({ id, label, icon: Icon }) => <button key={id} onClick={() => setActive(id)} className={`flex min-h-12 flex-col items-center justify-center gap-1 text-[11px] font-semibold ${active === id ? "text-teal-700" : "text-slate-400"}`}><Icon size={20} />{label}</button>)}
  </nav>;
}

const BackBtn = ({ onClick, label }) => <button onClick={onClick} className="mb-4 flex items-center gap-2 text-sm font-bold text-teal-700"><ArrowLeft size={17} /> {label}</button>;

/* ---------- page ---------- */
export default function Page() {
  const resultsRef = useRef(null);
  const profileImageInput = useRef(null);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [active, setActive] = useState("home");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [search, setSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [selected, setSelected] = useState(null);
  const [radius, setRadius] = useState(2);
  const [mapCity, setMapCity] = useState("Meerut");
  const [mapSearch, setMapSearch] = useState("");
  const [focusLocation, setFocusLocation] = useState(null);
  const [userLocation, setUserLocation] = useState(null);
  const [catalogueProducts, setCatalogueProducts] = useState([]);
  const [catalogueError, setCatalogueError] = useState("");
  const [locationPrompt, setLocationPrompt] = useState(false);
  const [userLocationError, setUserLocationError] = useState("");
  const [vendorRefreshKey, setVendorRefreshKey] = useState(0);
  const [vendorRefreshing, setVendorRefreshing] = useState(false);
  const [vendorsRefreshedAt, setVendorsRefreshedAt] = useState(null);
  const [mapCategory, setMapCategory] = useState("all");
  const [dark, setDark] = useState(false);
  const [profileEditing, setProfileEditing] = useState(false);
  const [profileForm, setProfileForm] = useState({ name: "", username: "", image: "" });
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileImageError, setProfileImageError] = useState("");
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [toast, setToast] = useState("");
  const [user, setUser] = useState(null);
  const [authRestoring, setAuthRestoring] = useState(true);
  const [auth, setAuth] = useState({ mode: "login", role: "member", step: "creds", email: "", password: "", passwordConfirm: "", username: "", otp: "", error: "", notice: "", busy: false, wait: 0 });
  const [catalogCategories, setCatalogCategories] = useState([]);
  const [vendorProfile, setVendorProfile] = useState(null);
  const [vendorItems, setVendorItems] = useState([]);
  const [vendorDashboardLoading, setVendorDashboardLoading] = useState(false);
  const [vendorDashboardError, setVendorDashboardError] = useState("");
  const [vendorProfileForm, setVendorProfileForm] = useState({ business_name: "", category: "", description: "", city: "" });
  const [vendorItemForm, setVendorItemForm] = useState({
    category_id: "",
    name: "",
    brand: "",
    description: "",
    unit: "1 unit",
    mrp: "",
    selling_price: "",
    quantity: "1",
    image_url: "",
  });
  const [vendorBusy, setVendorBusy] = useState(false);
  const [vendorFormError, setVendorFormError] = useState("");
  const [vendorLive, setVendorLive] = useState(false);
  const [vendorLiveInfo, setVendorLiveInfo] = useState(null);
  const [vendorLiveBusy, setVendorLiveBusy] = useState(false);
  const [vendorLiveError, setVendorLiveError] = useState("");
  const vendorLiveIntervalRef = useRef(null);
  const vendorGeoWatchRef = useRef(null);
  const vendorLastLocationRef = useRef(null);
  const vendorPingInFlightRef = useRef(false);
  const [vendorLocationAccuracy, setVendorLocationAccuracy] = useState(null);
  const [shopPin, setShopPin] = useState(null);
  const [showShopPinPicker, setShowShopPinPicker] = useState(false);
  const [shopPinSaving, setShopPinSaving] = useState(false);
  const [shopPinError, setShopPinError] = useState("");
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [inventoryText, setInventoryText] = useState("");
  const [inventoryDrafts, setInventoryDrafts] = useState([]);
  const [savingDraftIndex, setSavingDraftIndex] = useState(null);
  const [imageUploading, setImageUploading] = useState(false);
  const [imageUploadError, setImageUploadError] = useState("");
  const [imageInputMode, setImageInputMode] = useState("file");
  const mediaRecorderRef = useRef(null);
  const audioStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const [voiceTranscript, setVoiceTranscript] = useState("");
  const [editingInventoryId, setEditingInventoryId] = useState(null);
  const [selectedInventoryIds, setSelectedInventoryIds] = useState([]);
  const [vendorScrollTarget, setVendorScrollTarget] = useState("");
  const [selectedCatalogProduct, setSelectedCatalogProduct] = useState(null);
  const [creatingNewCatalogProduct, setCreatingNewCatalogProduct] = useState(false);
  const [liveVendors, setLiveVendors] = useState([]);
  const [liveVendorsError, setLiveVendorsError] = useState("");
  const [selectedLiveVendor, setSelectedLiveVendor] = useState(null);
  const [vendorRatingBusy, setVendorRatingBusy] = useState(false);
  const [vendorRatingError, setVendorRatingError] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  function stopVendorLocationTracking() {
    if (vendorLiveIntervalRef.current !== null) {
      clearInterval(vendorLiveIntervalRef.current);
      vendorLiveIntervalRef.current = null;
    }
    if (vendorGeoWatchRef.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(vendorGeoWatchRef.current);
    }
    vendorGeoWatchRef.current = null;
    vendorLastLocationRef.current = null;
    vendorPingInFlightRef.current = false;
  }

  useEffect(() => { document.documentElement.classList.toggle("dark", dark); }, [dark]);

  useEffect(() => {
    const initialQuery = new URLSearchParams(window.location.search).get("q");
    if (initialQuery) {
      setSearch(initialQuery);
      setRadius(5);
    }
  }, []);

  useEffect(() => {
    if (!user?.id) return;
    try {
      const savedProfile = JSON.parse(localStorage.getItem(`padosi-profile-${user.id}`) || "{}");
      setProfileForm(current => ({
        ...current,
        name: user.display_name || "",
        username: user.username || "",
        image: typeof savedProfile.image === "string" ? savedProfile.image : "",
      }));
    } catch {
      localStorage.removeItem(`padosi-profile-${user.id}`);
    }
  }, [user]);

  useEffect(() => { // restore session from the httpOnly cookie
    fetch(apiUrl("/api/auth/me"), { credentials: "include" })
      .then(async response => {
        if (response.status === 401) return null;
        if (!response.ok) throw new Error("Could not restore your sign-in session.");
        return response.json();
      })
      .then(data => {
        if (!data) return;
        setUser(data);
        if (data.role === "vendor") setActive("vendor");
      })
      .catch(error => setToast(error.message || "Could not restore your sign-in session."))
      .finally(() => setAuthRestoring(false));
  }, []);

  useEffect(() => {
    if (active !== "vendor" || user?.role !== "vendor") return;
    const controller = new AbortController();
    setVendorDashboardLoading(true);
    setVendorDashboardError("");
    fetch(apiUrl("/api/vendor/dashboard"), { credentials: "include", signal: controller.signal })
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail || "Could not load the vendor dashboard.");
        return data;
      })
      .then(data => {
        setVendorProfile(data.profile);
        setVendorItems((data.items || []).map(item => ({
          ...item,
          imageUrl: item.image || null,
          image: imageUrlForBrowser(item.image),
        })));
        if (data.profile) {
          const { business_name, category, description, city, latitude, longitude } = data.profile;
          setVendorProfileForm({ business_name, category, description, city });
          setShopPin(Number.isFinite(latitude) && Number.isFinite(longitude)
            ? { lat: latitude, lng: longitude }
            : null);
        }
        else setVendorProfileForm(current => ({ ...current, business_name: current.business_name || "", city: current.city || "" }));
        fetch(apiUrl("/api/vendor/live/status"), { credentials: "include", signal: controller.signal })
          .then(async response => {
            const status = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(status.detail || "Could not check your live status.");
            return status;
          })
          .then(status => {
            setVendorLive(Boolean(status.live));
            setVendorLiveInfo(status.session || null);
            if (status.live) startVendorLiveUpdates(status.session);
            else if (vendorLiveIntervalRef.current) {
              clearInterval(vendorLiveIntervalRef.current);
              vendorLiveIntervalRef.current = null;
            }
          })
          .catch(error => {
            if (error.name !== "AbortError") setVendorLiveError(error.message);
          });
      })
      .catch(error => {
        if (error.name !== "AbortError") setVendorDashboardError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setVendorDashboardLoading(false);
      });
    return () => controller.abort();
  }, [active, user]);

  const lastManualVendorRefreshRef = useRef(0);
  useEffect(() => {
    const manualRefresh = vendorRefreshKey !== lastManualVendorRefreshRef.current;
    lastManualVendorRefreshRef.current = vendorRefreshKey;
    const loadLiveVendors = () => {
      if (manualRefresh) setVendorRefreshing(true);
      const params = new URLSearchParams();
      if (mapCity !== "All cities") params.set("city", mapCity);
      fetch(apiUrl(`/api/live/vendors${params.toString() ? `?${params.toString()}` : ""}`))
        .then(async response => {
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.detail || "Could not load live vendors.");
          const canFilterByUserLocation = userLocation
            && userLocation.accuracy <= MAX_VENDOR_FILTER_ACCURACY_METERS;
          const vendors = (data.items || []).map(vendor => {
            if (!canFilterByUserLocation) return { ...vendor, distanceKm: null };
            const distanceKm = distanceInKm(userLocation, { lat: vendor.lat, lng: vendor.lng });
            return { ...vendor, distanceKm: Number(distanceKm.toFixed(2)) };
          });
          setLiveVendors(canFilterByUserLocation
            ? vendors.filter(vendor => vendor.distanceKm <= radius)
            : vendors);
          setLiveVendorsError("");
          setVendorsRefreshedAt(Date.now());
        })
        .catch(error => {
          setLiveVendors([]);
          setLiveVendorsError(error.message || "Could not load live vendors.");
        })
        .finally(() => {
          if (manualRefresh) setVendorRefreshing(false);
        });
    };
    loadLiveVendors();
    const timer = setInterval(loadLiveVendors, 20000);
    return () => clearInterval(timer);
  }, [userLocation, vendorLive, mapCity, radius, vendorRefreshKey]);

  useEffect(() => {
    if (auth.wait <= 0) return;
    const timer = setTimeout(() => setAuth(current => ({ ...current, wait: current.wait - 1 })), 1000);
    return () => clearTimeout(timer);
  }, [auth.wait]);

  useEffect(() => () => {
    stopVendorLocationTracking();
    if (mediaRecorderRef.current?.state === "recording") mediaRecorderRef.current.stop();
    audioStreamRef.current?.getTracks().forEach(track => track.stop());
  }, []);

  useEffect(() => {
    if (active !== "vendor" || !vendorScrollTarget) return;
    const target = document.getElementById(vendorScrollTarget);
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    setVendorScrollTarget("");
  }, [active, vendorScrollTarget, vendorDashboardLoading, vendorProfile]);

  useEffect(() => {
    Promise.all([
      fetch(apiUrl("/api/catalog/products")).then(r => { if (!r.ok) throw new Error("API unavailable"); return r.json(); }),
      fetch(apiUrl("/api/catalog/categories")).then(r => { if (!r.ok) throw new Error("API unavailable"); return r.json(); }),
    ])
      .then(([catalogData, categoryData]) => {
        setCatalogCategories(categoryData.items || []);
        setItems((catalogData.items || []).map(catalogProductToItem));
        setCatalogError("");
      })
      .catch(() => {
        setCatalogError("Could not connect to the vendor catalogue. Check that the backend is running.");
        setToast("Can't reach FastAPI yet. Start the backend on port 8000.");
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetch(apiUrl("/api/catalog/catalogue"))
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail || "Could not load catalogue products.");
        setCatalogueProducts(data.items || []);
        setCatalogueError("");
      })
      .catch(error => setCatalogueError(error.message || "Could not load catalogue products."));
  }, []);

  const activeItems = useMemo(() => {
    const catalogueByInventoryId = new Map(items.map(item => [String(item.inventoryId), item]));
    return liveVendors.flatMap(vendor => (vendor.products || [])
      .filter(product => product.inStock && product.stockQuantity > 0)
      .map(product => {
        const catalogueItem = catalogueByInventoryId.get(String(product.inventoryId));
        return catalogueItem ? {
          ...catalogueItem,
          name: vendor.businessName,
          city: vendor.city,
          distanceKm: vendor.distanceKm,
          lat: vendor.lat,
          lng: vendor.lng,
          vendorId: vendor.vendorId,
        } : null;
      })
      .filter(Boolean));
  }, [items, liveVendors]);
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return activeItems.filter(item => {
      if (item.type !== "vendor") return false;
      const matchesCategory = selectedCategory === "all" || item.category === selectedCategory;
      const matchesRadius = item.distanceKm == null || item.distanceKm <= radius;
      const searchableText = `${item.name} ${item.category} ${item.title} ${item.description} ${item.price}`.toLowerCase();
      return matchesCategory && matchesRadius && (!query || searchableText.includes(query));
    });
  }, [activeItems, selectedCategory, radius, search]);
  const productCategories = useMemo(() => [...new Set(
    activeItems.filter(item => item.type === "vendor").map(item => item.category).filter(Boolean)
  )].sort((a, b) => a.localeCompare(b)), [activeItems]);
  const productsByCategory = useMemo(() => {
    const groups = new Map();
    filtered.forEach(item => {
      const category = item.category || "Other";
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(item);
    });
    return [...groups.entries()].map(([category, products]) => ({ category, products }));
  }, [filtered]);
  const searchSuggestions = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return [];
    const listingTerms = activeItems.filter(item => item.type === "vendor").flatMap(item => [item.name, item.category, item.title]);
    return [...new Set([...SEARCH_DICTIONARY, ...listingTerms])]
      .filter(term => term.toLowerCase().includes(query) && term.toLowerCase() !== query)
      .slice(0, 7);
  }, [activeItems, search]);
  const submitSearch = event => {
    event.preventDefault();
    setSelectedCategory("all");
    setRadius(5);
    setActive("home");
    requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };
  const clearSearch = () => setSearch("");
  const openListing = item => {
    setSelected(item);
    setActive("detail");
  };
  const nav = page => { setSelected(null); setSelectedLiveVendor(null); setProfileEditing(false); setActive(page); };
  const notify = message => { setToast(message); setTimeout(() => setToast(""), 3000); };
  const updateProfileField = key => event => setProfileForm(current => ({ ...current, [key]: event.target.value }));
  const setVendorProfileField = key => event => setVendorProfileForm(current => ({ ...current, [key]: event.target.value }));
  const setVendorItemField = key => event => setVendorItemForm(current => ({ ...current, [key]: event.target.value }));
  const selectImageInputMode = mode => {
    if (mode === imageInputMode) return;
    setImageInputMode(mode);
    setImageUploadError("");
    setVendorItemForm(current => ({ ...current, image_url: "" }));
  };

  const saveVendorProfile = async event => {
    event.preventDefault();
    setVendorBusy(true);
    setVendorFormError("");
    try {
      const response = await fetch(apiUrl("/api/vendor/profile"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(vendorProfileForm),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not save your vendor profile.");
      setVendorProfile(data);
      nav("vendor");
      notify("Vendor profile saved.");
    } catch (error) {
      setVendorFormError(error.message);
    } finally {
      setVendorBusy(false);
    }
  };

  const sendVendorLivePing = async (lat, lng, accuracyMeters) => {
    const response = await fetch(apiUrl("/api/vendor/live"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ lat, lng, accuracy_meters: accuracyMeters }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || "Could not start live location session.");
    setVendorLive(true);
    setVendorLiveInfo(data.session || null);
    setVendorLiveError("");
  };

  const sendVendorShopPinPing = async () => {
    const response = await fetch(apiUrl("/api/vendor/live/shop-pin"), {
      method: "POST",
      credentials: "include",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || "Could not renew live sharing from the saved shop pin.");
    setVendorLive(true);
    setVendorLiveInfo(data.session || null);
    setVendorLiveError("");
  };

  const publishVendorLocation = async (coords, propagateError = false) => {
    const accuracy = Number.isFinite(coords.accuracy) ? coords.accuracy : null;
    if (accuracy === null || accuracy < 0) {
      const guidance = accuracy === null
        ? "GPS accuracy is unavailable. Enable precise location services and try again."
        : "The browser returned an invalid location accuracy. Try again.";
      setVendorLiveError(guidance);
      if (propagateError) throw new Error(guidance);
      return;
    }
    const location = {
      lat: coords.latitude,
      lng: coords.longitude,
      accuracy,
      measuredAt: Date.now(),
    };
    vendorLastLocationRef.current = location;
    setVendorLocationAccuracy(Math.round(location.accuracy));
    if (vendorPingInFlightRef.current) return;
    vendorPingInFlightRef.current = true;
    try {
      await sendVendorLivePing(location.lat, location.lng, location.accuracy);
    } catch (error) {
      setVendorLiveError(`Live location update failed: ${error.message}`);
      if (propagateError) throw error;
    } finally {
      vendorPingInFlightRef.current = false;
    }
  };

  const startVendorLiveUpdates = session => {
    if (session?.location_source === "shop_pin") {
      vendorLastLocationRef.current = {
        lat: Number(session.lat),
        lng: Number(session.lng),
        accuracy: null,
        measuredAt: Date.now(),
        source: "shop_pin",
      };
      setVendorLocationAccuracy(null);
      if (vendorLiveIntervalRef.current !== null) clearInterval(vendorLiveIntervalRef.current);
      if (vendorGeoWatchRef.current !== null) navigator.geolocation.clearWatch(vendorGeoWatchRef.current);
      vendorGeoWatchRef.current = null;
      vendorLiveIntervalRef.current = setInterval(() => {
        sendVendorShopPinPing()
          .catch(error => setVendorLiveError(`Shop pin update failed: ${error.message}`));
      }, 25000);
      return;
    }
    if (!navigator.geolocation) {
      setVendorLiveError("Location access is unavailable in this browser.");
      return;
    }
    const sessionAccuracy = Number(session?.accuracy_meters);
    if (session && Number.isFinite(Number(session.lat)) && Number.isFinite(Number(session.lng))
      && session.accuracy_meters !== null && session.accuracy_meters !== undefined
      && Number.isFinite(sessionAccuracy) && sessionAccuracy <= MAX_VENDOR_GPS_ACCURACY_METERS) {
      const measuredAt = Number(session.updated_at) * 1000;
      if (Number.isFinite(measuredAt) && Date.now() - measuredAt <= 60000) {
        vendorLastLocationRef.current = {
          lat: Number(session.lat),
          lng: Number(session.lng),
          accuracy: sessionAccuracy,
          measuredAt,
        };
        setVendorLocationAccuracy(Math.round(sessionAccuracy));
      }
    }
    if (vendorLiveIntervalRef.current !== null) clearInterval(vendorLiveIntervalRef.current);
    if (vendorGeoWatchRef.current !== null) navigator.geolocation.clearWatch(vendorGeoWatchRef.current);
    vendorGeoWatchRef.current = navigator.geolocation.watchPosition(
      ({ coords }) => { publishVendorLocation(coords); },
      error => {
        setVendorLiveError(geolocationErrorMessage(error));
        if (error.code === 1) stopVendorLocationTracking();
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
    );
    vendorLiveIntervalRef.current = setInterval(() => {
      const location = vendorLastLocationRef.current;
      if (!location || Date.now() - location.measuredAt > 60000) {
        setVendorLiveError("No fresh GPS fix for 60 seconds. Live sharing will expire until location updates resume.");
        return;
      }
      if (vendorPingInFlightRef.current) return;
      vendorPingInFlightRef.current = true;
      const update = location.source === "shop_pin"
        ? sendVendorShopPinPing()
        : sendVendorLivePing(location.lat, location.lng, location.accuracy);
      update
        .catch(error => setVendorLiveError(`Live location update failed: ${error.message}`))
        .finally(() => { vendorPingInFlightRef.current = false; });
    }, 25000);
  };

  const stopVendorGoLive = async () => {
    stopVendorLocationTracking();
    setVendorLocationAccuracy(null);
    setVendorLiveBusy(true);
    setVendorLiveError("");
    try {
      const response = await fetch(apiUrl("/api/vendor/live"), { method: "DELETE", credentials: "include" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not stop live sharing.");
      setVendorLive(false);
      setVendorLiveInfo(null);
      notify("Live sharing stopped.");
    } catch (error) {
      setVendorLiveError(error.message || "Could not stop live sharing.");
    } finally {
      setVendorLiveBusy(false);
    }
  };

  const rateLiveVendor = async rating => {
    if (!selectedLiveVendor) return;
    if (!user || user.role !== "member") {
      patchAuth({ mode: "login", role: "member", error: "" });
      nav("login");
      notify("Sign in as a buyer to rate this vendor.");
      return;
    }
    setVendorRatingBusy(true);
    setVendorRatingError("");
    try {
      const response = await fetch(apiUrl(`/api/vendor/${selectedLiveVendor.vendorId}/rating`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ rating }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not save your rating.");
      const updateRating = vendor => vendor.vendorId === selectedLiveVendor.vendorId
        ? { ...vendor, ratingAverage: data.ratingAverage, ratingCount: data.ratingCount }
        : vendor;
      setLiveVendors(current => current.map(updateRating));
      setSelectedLiveVendor(current => current ? updateRating(current) : current);
      notify("Your vendor rating was saved.");
    } catch (error) {
      setVendorRatingError(error.message || "Could not save your rating.");
    } finally {
      setVendorRatingBusy(false);
    }
  };

  const startVendorGoLive = async () => {
    if (!navigator.geolocation) {
      setVendorLiveError("Location access is unavailable in this browser.");
      return;
    }
    if (!window.isSecureContext) {
      setVendorLiveError("Location access requires HTTPS or localhost.");
      return;
    }
    if (!vendorProfile?.setup_complete) {
      setVendorScrollTarget("vendor-profile-setup");
      setVendorLiveError("Complete your vendor profile before sharing your location.");
      return;
    }
    setVendorLiveBusy(true);
    setVendorLiveError("");
    try {
      const permissionState = await getGeolocationPermissionState();
      if (permissionState === "denied") {
        throw new Error("Location permission is blocked for this site, so the browser cannot show a new prompt. Open the site permissions beside the address bar, set Location to Allow (or Ask), then click GO LIVE again.");
      }
      const { coords } = await getAccuratePosition(
        navigator.geolocation,
        MAX_VENDOR_GPS_ACCURACY_METERS,
        VENDOR_GPS_FIX_TIMEOUT_MS,
        true
      );
      await publishVendorLocation(coords, true);
      if (!vendorLive) notify("You are now LIVE to nearby customers!");
      startVendorLiveUpdates();
    } catch (error) {
      setVendorLiveError(error.code ? geolocationErrorMessage(error) : error.message || "Could not go live.");
    } finally {
      setVendorLiveBusy(false);
    }
  };

  const saveShopPin = async () => {
    if (!shopPin) return;
    setShopPinSaving(true);
    setShopPinError("");
    try {
      const response = await fetch(apiUrl("/api/vendor/location"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(shopPin),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not save your shop pin.");
      const savedPin = { lat: data.latitude, lng: data.longitude };
      setShopPin(savedPin);
      setVendorProfile(current => current ? { ...current, latitude: savedPin.lat, longitude: savedPin.lng } : current);
      setShowShopPinPicker(false);
      notify("Shop pin saved. Use the explicit shop-pin option to share this fixed location.");
    } catch (error) {
      setShopPinError(error.message || "Could not save your shop pin.");
    } finally {
      setShopPinSaving(false);
    }
  };

  const startVendorShopPinLive = async () => {
    setVendorLiveBusy(true);
    setVendorLiveError("");
    try {
      await sendVendorShopPinPing();
      startVendorLiveUpdates({
        ...vendorProfile,
        ...shopPin,
        location_source: "shop_pin",
      });
      if (!vendorLive) notify("Your saved shop pin is now visible to nearby customers.");
    } catch (error) {
      setVendorLiveError(error.message || "Could not start sharing from your saved shop pin.");
    } finally {
      setVendorLiveBusy(false);
    }
  };

  const uploadVendorImage = async event => {
    const inputElement = event.currentTarget;
    const file = inputElement.files?.[0];
    inputElement.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setImageUploadError("Choose an image file (PNG, JPEG, GIF, or WebP).");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setImageUploadError("Product images must be 5 MB or smaller.");
      return;
    }

    setImageUploading(true);
    setImageUploadError("");
    try {
      const formData = new FormData();
      formData.append("image", file);
      const response = await fetch(apiUrl("/api/catalog/inventory/images"), {
        method: "POST",
        credentials: "include",
        body: formData,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not upload this image.");
      setVendorItemForm(current => ({ ...current, image_url: data.image_url }));
    } catch (error) {
      setImageUploadError(error.message || "Could not upload this image.");
    } finally {
      setImageUploading(false);
    }
  };

  const transcribeVoiceDraft = async blob => {
    setVoiceBusy(true);
    setVoiceError("");
    try {
      const formData = new FormData();
      formData.append("audio", new File([blob], "inventory-voice.webm", {
        type: blob.type || "audio/webm",
      }));
      const response = await fetch(apiUrl("/api/catalog/inventory/voice-draft"), {
        method: "POST",
        credentials: "include",
        body: formData,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not transcribe this recording.");
      await stageInventoryDrafts(data);
    } catch (error) {
      setVoiceError(error.message || "Could not transcribe this recording.");
    } finally {
      setVoiceBusy(false);
    }
  };

  const toggleVoiceRecording = async () => {
    if (recordingVoice) {
      mediaRecorderRef.current?.stop();
      setRecordingVoice(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setVoiceError("Audio recording is not supported in this browser.");
      return;
    }
    try {
      setVoiceError("");
      setVoiceTranscript("");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioStreamRef.current = stream;
      audioChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = event => {
        if (event.data.size) audioChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        stream.getTracks().forEach(track => track.stop());
        setRecordingVoice(false);
        setVoiceError("The browser could not record audio. Check microphone access and try again.");
      };
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        audioStreamRef.current = null;
        const recording = new Blob(audioChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (recording.size) transcribeVoiceDraft(recording);
        else setVoiceError("The recording was empty. Speak clearly and try again.");
      };
      recorder.start();
      setRecordingVoice(true);
    } catch (error) {
      setVoiceError(error.message || "Microphone access was denied or unavailable.");
    }
  };

  const editVendorItem = item => {
    setEditingInventoryId(Number(item.inventoryId));
    setSelectedCatalogProduct(null);
    setCreatingNewCatalogProduct(true);
    setVoiceError("");
    setImageUploadError("");
    setImageInputMode(imageInputModeFor(item.imageUrl));
    setVendorFormError("");
    setVendorItemForm({
      category_id: String(item.categoryId || ""),
      name: item.title,
      brand: item.brand || "",
      description: item.description || "",
      unit: item.unit || "1 unit",
      mrp: String(item.mrp ?? ""),
      selling_price: String(item.sellingPrice ?? ""),
      quantity: String(item.quantity ?? 0),
      image_url: item.imageUrl || "",
    });
    document.getElementById("vendor-inventory")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const cancelInventoryEdit = () => {
    setEditingInventoryId(null);
    setSelectedCatalogProduct(null);
    setImageUploadError("");
    setImageInputMode("file");
    setVendorFormError("");
    setVendorItemForm({
      category_id: "",
      name: "",
      brand: "",
      description: "",
      unit: "1 unit",
      mrp: "",
      selling_price: "",
      quantity: "1",
      image_url: "",
    });
  };

  const addVendorItem = async (event, options = {}) => {
    event?.preventDefault();
    const form = options.form || vendorItemForm;
    const currentEditingId = options.forceNew ? null : editingInventoryId;
    const currentSelectedProduct = options.forceNew ? null : selectedCatalogProduct;
    if (!vendorProfile) return false;
    if (!form.category_id) {
      setVendorFormError("Choose a product category before saving.");
      return false;
    }
    if (!form.name.trim() || !form.unit.trim() || !form.mrp || !form.selling_price || form.quantity === "") {
      setVendorFormError("Enter the product name, unit, MRP, selling price, and stock quantity.");
      return false;
    }
    if (Number(form.selling_price) > Number(form.mrp)) {
      setVendorFormError("Your selling price cannot be higher than the MRP.");
      return false;
    }
    setVendorBusy(true);
    setVendorFormError("");
    try {
      const endpoint = currentEditingId
        ? `/api/catalog/inventory/${currentEditingId}`
        : currentSelectedProduct ? "/api/catalog/inventory" : "/api/catalog/products";
      const payload = currentEditingId
        ? {
          category_id: Number(form.category_id),
          name: form.name.trim(),
          brand: form.brand.trim() || "Unbranded",
          description: form.description.trim(),
          unit: form.unit.trim(),
          mrp: Number(form.mrp),
          selling_price: Number(form.selling_price),
          stock_quantity: Number(form.quantity),
          delivery_eta_mins: 20,
          image_url: form.image_url.trim() || null,
        }
        : currentSelectedProduct
        ? {
          product_id: currentSelectedProduct.id,
          mrp: Number(form.mrp),
          selling_price: Number(form.selling_price),
          stock_quantity: Number(form.quantity),
          delivery_eta_mins: 20,
          image_url: form.image_url.trim() || null,
        }
        : {
          sku: `NH-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
          category_id: Number(form.category_id),
          name: form.name.trim(),
          brand: form.brand.trim() || "Unbranded",
          description: form.description.trim(),
          unit: form.unit.trim(),
          mrp: Number(form.mrp),
          selling_price: Number(form.selling_price),
          stock_quantity: Number(form.quantity),
          delivery_eta_mins: 20,
          image_url: form.image_url.trim() || null,
        };
      const response = await fetch(apiUrl(endpoint), {
        method: currentEditingId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not save this item.");
      const homeItem = catalogProductToItem(data.item);
      const savedItem = vendorInventoryItemFromApi(data.item);
      setVendorItems(current => [savedItem, ...current.filter(item => item.id !== savedItem.id)]);
      setItems(current => [homeItem, ...current.filter(item => item.inventoryId !== data.item.inventoryId)]);
      setCatalogueProducts(current => [data.item, ...current.filter(item => item.id !== data.item.id)]);
      setSelectedInventoryIds(current => current.filter(id => id !== savedItem.id));
      setEditingInventoryId(null);
      setSelectedCatalogProduct(null);
      setCreatingNewCatalogProduct(false);
      setImageInputMode("file");
      if (!options.preserveVoice) setVoiceTranscript("");
      setVendorItemForm({
        category_id: "",
        name: "",
        brand: "",
        description: "",
        unit: "1 unit",
        mrp: "",
        selling_price: "",
        quantity: "1",
        image_url: "",
      });
      if (!options.silent) {
        notify(options.successMessage || (currentEditingId ? "Inventory item updated." : "Item saved to your vendor dashboard."));
      }
      return true;
    } catch (error) {
      setVendorFormError(error.message || "Could not save this item.");
      return false;
    } finally {
      setVendorBusy(false);
    }
  };

  const stageInventoryDrafts = async data => {
    const extractedDrafts = (data.drafts || (data.draft ? [data.draft] : []))
      .map(inventoryDraftToForm)
      .filter(draft => draft.name || draft.unit || draft.quantity);
    if (!extractedDrafts.length) {
      throw new Error("I couldn’t identify any item details. Include an item name and stock amount, then try again.");
    }

    setVoiceTranscript(data.transcript || "");
    setVendorFormError("");
    setSelectedCatalogProduct(null);
    setCreatingNewCatalogProduct(true);
    let addedCount = 0;
    const needsReview = [];
    for (const draft of extractedDrafts) {
      if (!isInventoryDraftComplete(draft)) {
        needsReview.push(draft);
        continue;
      }
      const saved = await addVendorItem(null, {
        form: draft,
        forceNew: true,
        silent: true,
        preserveVoice: true,
      });
      if (saved) addedCount += 1;
      else needsReview.push(draft);
    }
    if (needsReview.length) {
      setInventoryDrafts(current => [...current, ...needsReview]);
    }
    if (addedCount) {
      notify(`${addedCount} ${addedCount === 1 ? "item" : "items"} added to inventory.`);
    }
    setVoiceError(needsReview.length
      ? `${addedCount ? `${addedCount} added. ` : ""}${needsReview.length} draft${needsReview.length === 1 ? "" : "s"} ready for review. Add prices or other missing details, then save.`
      : "");
    document.getElementById("inventory-draft-review")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const submitInventoryText = async event => {
    event.preventDefault();
    const text = inventoryText.trim();
    if (!text) {
      setVoiceError("Describe one or more items and include the stock amount.");
      return;
    }
    setVoiceBusy(true);
    setVoiceError("");
    try {
      const response = await fetch(apiUrl("/api/catalog/inventory/text-draft"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ text }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not read the inventory description.");
      await stageInventoryDrafts(data);
      setInventoryText("");
    } catch (error) {
      setVoiceError(error.message || "Could not read the inventory description.");
    } finally {
      setVoiceBusy(false);
    }
  };

  const updateInventoryDraft = (index, key, value) => {
    setInventoryDrafts(current => current.map((draft, draftIndex) => (
      draftIndex === index ? { ...draft, [key]: value } : draft
    )));
  };

  const saveInventoryDraft = async index => {
    const draft = inventoryDrafts[index];
    if (!draft || !isInventoryDraftComplete(draft)) return;
    setSavingDraftIndex(index);
    try {
      const saved = await addVendorItem(null, {
        form: draft,
        forceNew: true,
        silent: true,
        preserveVoice: true,
      });
      if (saved) {
        setInventoryDrafts(current => current.filter((_, draftIndex) => draftIndex !== index));
        notify(`${draft.name} added to inventory.`);
      }
    } finally {
      setSavingDraftIndex(null);
    }
  };

  const removeVendorItem = async item => {
    setVendorFormError("");
    const inventoryId = Number(item.id.replace("saved-", ""));
    try {
      const response = await fetch(apiUrl(`/api/catalog/inventory/${inventoryId}`), {
        method: "DELETE",
        credentials: "include",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not remove this item.");
      setVendorItems(current => current.filter(existing => existing.id !== item.id));
      setItems(current => current.filter(existing => existing.inventoryId !== inventoryId));
      setSelectedInventoryIds(current => current.filter(id => id !== item.id));
      notify("Inventory item removed.");
    } catch (error) {
      setVendorFormError(error.message);
    }
  };

  const removeSelectedVendorItems = async () => {
    const selected = vendorItems.filter(item => selectedInventoryIds.includes(item.id));
    if (!selected.length) return;
    setVendorBusy(true);
    setVendorFormError("");
    const removedIds = [];
    let failure = null;
    try {
      for (const item of selected) {
        const inventoryId = Number(item.id.replace("saved-", ""));
        const response = await fetch(apiUrl(`/api/catalog/inventory/${inventoryId}`), {
          method: "DELETE",
          credentials: "include",
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          failure = new Error(data.detail || `Could not remove ${item.title}.`);
          break;
        }
        removedIds.push({ id: item.id, inventoryId });
      }
      if (removedIds.length) {
        const removedItemIds = new Set(removedIds.map(item => item.id));
        const removedInventoryIds = new Set(removedIds.map(item => item.inventoryId));
        setVendorItems(current => current.filter(item => !removedItemIds.has(item.id)));
        setItems(current => current.filter(item => !removedInventoryIds.has(item.inventoryId)));
        setSelectedInventoryIds(current => current.filter(id => !removedItemIds.has(id)));
      }
      if (failure) throw failure;
      notify(`${removedIds.length} inventory ${removedIds.length === 1 ? "item" : "items"} removed.`);
    } catch (error) {
      setVendorFormError(error.message || "Could not remove selected items.");
    } finally {
      setVendorBusy(false);
    }
  };

  const saveProfile = async event => {
    event.preventDefault();
    if (!user) return;
    const displayName = profileForm.name.trim();
    if (!displayName) return;
    try {
      const response = await fetch(apiUrl("/api/auth/profile"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ display_name: displayName }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not save your profile.");
      setUser(data);
      setProfileForm(current => ({ ...current, name: data.display_name || "", username: data.username || "" }));
      setProfileEditing(false);
      setProfileSaved(true);
      try {
        localStorage.setItem(`padosi-profile-${user.id}`, JSON.stringify({ image: profileForm.image }));
        notify("Profile saved to your account.");
      } catch {
        notify("Your name was saved, but the profile photo could not be saved in this browser.");
      }
    } catch (error) {
      notify(error.message || "Could not save your profile.");
    }
  };

  const handleProfileImage = event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setProfileImageError("Choose an image file.");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setProfileImageError("Choose an image smaller than 8 MB.");
      return;
    }

    setProfileImageError("");
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        const image = new Image();
        image.onload = () => {
          const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          const context = canvas.getContext("2d");
          if (!context) {
            setProfileImageError("Image editing isn't available in this browser.");
            return;
          }
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          setProfileForm(current => ({ ...current, image: canvas.toDataURL("image/jpeg", 0.82) }));
        };
        image.onerror = () => setProfileImageError("The selected image could not be decoded.");
        image.src = reader.result;
      } else {
        setProfileImageError("The selected image could not be read.");
      }
    };
    reader.onerror = () => setProfileImageError("The selected image could not be read.");
    reader.readAsDataURL(file);
    event.target.value = "";
  };

  const patchAuth = p => setAuth(a => ({ ...a, ...p }));
  const completeSignIn = data => {
    setUser(data);
    setProfileForm(current => ({
      ...current,
      name: data.display_name || "",
      username: data.username || "",
    }));
    patchAuth({ step: "creds", password: "", otp: "", error: "", notice: "", wait: 0 });
    setLocationPrompt(data.role !== "vendor");
    setUserLocationError("");
    nav(data.role === "vendor" ? "vendor" : "home");
  };
  const otpNotice = data => data.cooldown
    ? `A recent code is still valid. Use that email; you can request another in ${data.resend_after} seconds.`
    : data.email_sent
      ? `A 6-digit verification code was sent to ${auth.email}. It expires in 5 minutes.`
      : "No verification code was sent. Check the email address and try again.";
  async function authCall(path, body, onOk) {
    patchAuth({ busy: true, error: "" });
    try {
      const r = await authFetch(path, body);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Check your details and try again.");
      onOk(data);
    } catch (e) { patchAuth({ error: e.message === "Failed to fetch" ? "Can't reach the server. Is FastAPI running?" : e.message || "Something went wrong. Please try again." }); }
    finally { patchAuth({ busy: false }); }
  }
  const submitCreds = e => {
    e.preventDefault();
    if (auth.mode === "register" && auth.password !== auth.passwordConfirm) {
      patchAuth({ error: "Your passwords do not match." });
      return;
    }
    if (new TextEncoder().encode(auth.password).length > 72) {
      patchAuth({ error: "Password must be no longer than 72 bytes. Try fewer special or accented characters." });
      return;
    }
    const credentials = { email: auth.email.trim().toLowerCase(), password: auth.password };
    if (auth.mode === "register") {
      credentials.username = auth.username.trim().toLowerCase();
      credentials.role = auth.role;
    }
    authCall(auth.mode, credentials, data => {
      if (data.otp_required) {
        patchAuth({ step: "otp", otp: "", wait: data.resend_after || 30, notice: otpNotice(data) });
      } else {
        completeSignIn(data);
      }
    });
  };
  const submitOtp = e => {
    e.preventDefault();
    authCall("verify-otp", { email: auth.email.trim().toLowerCase(), otp: auth.otp }, data => {
      if (auth.mode === "register") {
        setUser(data);
        patchAuth({ step: "role", otp: "", error: "", notice: "" });
      } else {
        completeSignIn(data);
      }
    });
  };
  const selectAccountRole = async role => {
    patchAuth({ busy: true, error: "" });
    try {
      const response = await fetch(apiUrl("/api/auth/role"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ role }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not save your account role.");
      completeSignIn(data);
    } catch (error) {
      patchAuth({ error: error.message || "Could not save your account role." });
    } finally {
      patchAuth({ busy: false });
    }
  };
  const resendOtp = () => authCall("resend-otp", { email: auth.email.trim().toLowerCase() }, data => patchAuth({ wait: data.resend_after || 30, notice: otpNotice(data) }));
  const clearUserLocation = () => {
    setUserLocation(null);
    setFocusLocation(null);
    setUserLocationError("");
    notify("Location cleared from this page.");
  };
  const requestUserLocation = () => {
    if (!navigator.geolocation) {
      setUserLocationError("Location access is unavailable in this browser.");
      return;
    }
    if (!window.isSecureContext) {
      setUserLocationError("Location access requires HTTPS or localhost.");
      return;
    }
    setUserLocationError("");
    getAccuratePosition(navigator.geolocation, MAX_BUYER_MAP_ACCURACY_METERS, 15000)
      .then(({ coords }) => {
        const location = {
          lat: coords.latitude,
          lng: coords.longitude,
          accuracy: Math.round(coords.accuracy),
        };
        setUserLocation(location);
        setFocusLocation({
          ...location,
          zoom: location.accuracy <= MAX_VENDOR_FILTER_ACCURACY_METERS ? 14 : 7,
        });
        setMapCity("All cities");
        setLocationPrompt(false);
        setUserLocationError("");
        nav("map");
      })
      .catch(error => setUserLocationError(geolocationErrorMessage(error)));
  };
  const logout = async () => {
    stopVendorLocationTracking();
    try {
      const response = await fetch(apiUrl("/api/auth/logout"), { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error("The server could not end your session.");
    } catch (error) {
      notify(error.message || "Could not sign out. Check your connection and try again.");
      return;
    }
    setUserLocation(null);
    setFocusLocation(null);
    setUser(null);
    setProfileForm({ name: "", username: "", image: "" });
    setLocationPrompt(false);
    nav("home");
    notify("Signed out");
  };

  const mapCities = [...new Set([
    ...Object.keys(CITY_CENTERS),
    ...liveVendors.map(vendor => vendor.city).filter(Boolean),
  ])].sort((a, b) => a.localeCompare(b));
  const mapNeedle = mapSearch.trim().toLowerCase();
  const mapCategories = [...new Set(liveVendors.map(vendor => vendor.category).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  const visibleLiveVendors = liveVendors.filter(vendor => {
    const searchable = `${vendor.businessName} ${vendor.category} ${vendor.city}`.toLowerCase();
    return (mapCategory === "all" || vendor.category === mapCategory)
      && (!mapNeedle || searchable.includes(mapNeedle));
  });
  const setMapRadius = nextRadius => {
    setRadius(nextRadius);
    requestUserLocation();
  };
  const recenterMap = requestUserLocation;
  const navigateVendor = section => {
    if (section === "account") {
      nav("profile");
      return;
    }
    if (section === "items") {
      setVendorScrollTarget(vendorProfile?.setup_complete ? "vendor-inventory" : "vendor-profile-setup");
    } else if (section === "live") {
      setVendorScrollTarget(vendorProfile?.setup_complete ? "vendor-live" : "vendor-profile-setup");
    } else {
      setVendorScrollTarget("");
    }
    nav("vendor");
  };

  const topbar = <header className="surface site-header sticky top-0 z-20 border-b border-slate-100 bg-white/90 backdrop-blur">
    <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
      <button onClick={() => nav("home")} className="flex items-center gap-2"><span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-teal-600 text-white"><MapPin size={22} /></span><span className="text-xl font-black tracking-tight">Nearhood<span className="text-teal-600">.</span><span className="muted ml-2 hidden text-xs font-medium text-slate-400 sm:inline">Good things live nearby</span></span></button>
      <div className="hidden items-center gap-1 md:flex">
        {LINKS.map(([id, label]) => <button key={id} onClick={() => nav(id)} className={`rounded-full px-4 py-2 text-sm font-semibold ${active === id ? "bg-teal-50 text-teal-700" : "text-slate-500 hover:bg-slate-50"}`}>{label}</button>)}
        {user?.role === "vendor" && <button onClick={() => nav("vendor")} className={`rounded-full px-4 py-2 text-sm font-semibold ${active === "vendor" ? "bg-teal-50 text-teal-700" : "text-slate-500 hover:bg-slate-50"}`}>Vendor dashboard</button>}
      </div>
      <div className="flex items-center gap-2">
        <button aria-label={authRestoring ? "Checking sign-in" : user ? "Account" : "Sign in"} disabled={authRestoring} onClick={() => nav(user ? "profile" : "login")} className="flex h-10 items-center gap-2 rounded-full bg-teal-600 px-3 text-sm font-bold text-white hover:bg-teal-700 disabled:opacity-70 sm:px-4">{user ? <UserRound size={16} /> : <Lock size={16} />}<span className="hidden sm:inline">{authRestoring ? "Checking…" : user ? "Account" : "Sign in"}</span></button>
        <button aria-label="Toggle dark mode" onClick={() => setDark(v => !v)} className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-700">{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
      </div>
    </div>
  </header>;

  const home = <>
    <section className="home-hero relative rounded-[2rem] bg-gradient-to-br from-teal-900 via-teal-800 to-teal-600 p-5 text-white shadow-[12px_12px_28px_#c4cdd6,-10px_-10px_26px_#ffffff] sm:p-8">
      <div className="hero-scene" aria-hidden="true"><div className="hero-scene__halo" /><div className="hero-scene__platform" /><div className="hero-scene__shop"><span className="hero-scene__window" /></div><span className="hero-scene__spark" /></div>
      <div className="relative z-10 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-teal-100">Your neighbourhood, made useful</p>
          <h1 className="mt-2 max-w-xl text-3xl font-black leading-tight sm:text-4xl">Shop everyday essentials nearby.</h1>
          <p className="mt-2 max-w-lg text-sm leading-6 text-teal-50">Browse groceries, household needs and more from neighbourhood shops.</p>
        </div>
        <button onClick={() => nav("map")} className="flex items-center gap-2 rounded-full bg-white/15 px-3 py-2 text-xs font-bold text-white transition hover:bg-white/25"><LocateFixed size={15} /> Meerut <ChevronDown size={14} /></button>
      </div>
      <form onSubmit={submitSearch} role="search" className="relative z-10 mt-5 flex min-h-12 items-center gap-3 rounded-2xl bg-white px-4 text-slate-500 shadow-[inset_4px_4px_8px_#c9d3dd,inset_-4px_-4px_8px_#ffffff] focus-within:ring-2 focus-within:ring-teal-200">
        <Search size={19} aria-hidden="true" />
        <input
          aria-label="Search products and categories"
          aria-autocomplete="list"
          aria-expanded={searchFocused && searchSuggestions.length > 0}
          aria-controls="listing-search-suggestions"
          role="combobox"
          value={search}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setTimeout(() => setSearchFocused(false), 120)}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search products, brands, or categories…"
          className="min-w-0 flex-1 bg-transparent py-3 text-sm text-slate-800 outline-none placeholder:text-slate-400"
        />
        {search && <button type="button" aria-label="Clear search" onClick={clearSearch} className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X size={17} /></button>}
        <button type="submit" className="rounded-xl bg-teal-700 px-4 py-2 text-sm font-bold text-white transition hover:bg-teal-800">Search</button>
        {searchFocused && searchSuggestions.length > 0 && <ul id="listing-search-suggestions" role="listbox" className="surface absolute inset-x-0 top-[calc(100%+10px)] z-40 max-h-[min(45vh,18rem)] overflow-y-auto rounded-2xl p-2 text-slate-800">
          {searchSuggestions.map(suggestion => <li key={suggestion} role="option" aria-selected="false">
            <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => { setSearch(suggestion); setSearchFocused(false); setSelectedCategory("all"); setRadius(5); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm hover:bg-teal-50">
              <Search size={14} className="shrink-0 text-teal-700" /><span>{suggestion}</span>
            </button>
          </li>)}
        </ul>}
      </form>
    </section>
    <section className="mt-7" aria-labelledby="shop-categories-heading">
      <div className="mb-3">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-teal-700">Browse the catalogue</p>
        <h2 id="shop-categories-heading" className="mt-1 text-xl font-black">Shop by category</h2>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-2" aria-label="Product categories">
        {["all", ...productCategories].map(category => {
          const count = category === "all" ? activeItems.length : activeItems.filter(item => item.category === category).length;
          const label = category === "all" ? "All items" : category;
          return <button key={category} type="button" aria-pressed={selectedCategory === category} onClick={() => {
            setSelectedCategory(category);
            requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
          }} className={`shrink-0 rounded-full px-4 py-2.5 text-xs font-bold transition ${selectedCategory === category ? "bg-teal-700 text-white shadow-sm" : "surface border border-slate-200 bg-white text-slate-600 hover:text-teal-700"}`}>
            {label}<span className={`ml-2 ${selectedCategory === category ? "text-teal-100" : "text-slate-400"}`}>{count}</span>
          </button>;
        })}
      </div>
    </section>
    {liveVendorsError && <p role="alert" className="mt-5 rounded-xl bg-rose-50 p-4 text-sm font-semibold text-rose-700">Live vendor discovery is unavailable: {liveVendorsError}</p>}
    {liveVendors.length > 0 && <section className="mt-7">
      <div className="mb-3 flex items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-700">Live right now</p>
          <h2 className="mt-1 text-xl font-black">Live vendors nearby ({liveVendors.length})</h2>
          <p className={sub}>Vendors sharing their live location are shown here.</p>
        </div>
        <button onClick={() => nav("map")} className="surface flex shrink-0 items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold text-emerald-800"><MapIcon size={16} /> View live map</button>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {liveVendors.map(vendor => (
          <article key={vendor.vendorId} className="surface rounded-2xl border border-emerald-200 bg-white p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-1 text-[10px] font-black uppercase text-emerald-800">LIVE · {vendor.category}</span>
                <h3 className="mt-2 text-lg font-black">{vendor.businessName}</h3>
                <p className="muted text-xs text-slate-500">{vendor.city}{vendor.distanceKm != null ? ` · ${vendor.distanceKm} km away` : ""}</p>
                <p className="mt-1 flex items-center gap-1 text-xs font-bold text-amber-700">
                  <Star size={13} fill="currentColor" /> {vendor.ratingCount ? `${vendor.ratingAverage} · ${vendor.ratingCount} ratings` : "New vendor · no ratings yet"}
                </p>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => { setFocusLocation({ lat: vendor.lat, lng: vendor.lng, zoom: 16 }); nav("map"); setSelectedLiveVendor(vendor); }} className="rounded-xl bg-teal-50 px-3 py-2 text-xs font-bold text-teal-800">Map</button>
                <a href={`https://www.google.com/maps/dir/?api=1&destination=${vendor.lat},${vendor.lng}`} target="_blank" rel="noreferrer" className="rounded-xl bg-emerald-700 px-3 py-2 text-xs font-bold text-white">Navigate</a>
              </div>
            </div>
            {vendor.products?.length > 0 ? (
              <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-3">
                {vendor.products.slice(0, 4).map(prod => (
                  <div key={prod.inventoryId} className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-700">{prod.name} ({prod.unit})</span>
                    <span className="font-bold text-teal-800">₹{prod.sellingPrice} · {prod.inStock ? `${prod.stockQuantity} in stock` : "Out of stock"}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted mt-3 border-t border-slate-100 pt-3 text-xs text-slate-500">No products listed yet.</p>
            )}
          </article>
        ))}
      </div>
    </section>}
    <section ref={resultsRef} className="mt-8 scroll-mt-24">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-teal-700">{search.trim() ? "Catalogue search" : "Fresh from nearby shops"}</p>
          <h2 className="mt-1 text-xl font-black">{search.trim() ? "Search results" : "Shop near you"}</h2>
          <p className={sub}>{filtered.length} {filtered.length === 1 ? "product" : "products"}{search.trim() ? ` for “${search.trim()}”` : " to explore"}</p>
        </div>
        <button onClick={() => { setSelectedCategory("all"); setRadius(5); setSearch(""); }} className="text-sm font-bold text-teal-700 hover:text-teal-900">See all products <ArrowRight size={15} className="inline" /></button>
      </div>
      {productsByCategory.map(({ category, products }) => <section key={category} className="mb-8">
        <div className="mb-3 flex items-end justify-between gap-3">
          <h3 className="text-lg font-black">{category}</h3>
          <span className="muted text-xs font-semibold text-slate-500">{products.length} {products.length === 1 ? "item" : "items"}</span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {products.map(item => <ProductCard key={item.id} item={item} onOpen={openListing} />)}
        </div>
      </section>)}
      {!loading && catalogError && <div role="alert" className="surface rounded-2xl bg-white p-6 text-center"><p className="font-bold">Vendor catalogue is temporarily unavailable</p><p className="muted mt-1 text-sm text-slate-500">{catalogError}</p><button className="mt-3 text-sm font-bold text-teal-700" onClick={() => window.location.reload()}>Try again</button></div>}
      {!loading && !catalogError && !filtered.length && <div className="surface rounded-2xl bg-white p-8 text-center"><Search className="mx-auto text-slate-400" /><p className="mt-2 font-bold">{activeItems.length === 0 ? "No live vendor items are available yet" : search.trim() ? "No results found" : "No matches nearby"}</p><p className="muted mt-1 text-sm text-slate-500">{activeItems.length === 0 ? "Items appear here when a vendor is live and has available stock." : search.trim() ? "Try another keyword or browse all categories." : "Try another category or increase your search area."}</p>{activeItems.length > 0 && <button className="mt-3 text-sm font-bold text-teal-700" onClick={() => { setSelectedCategory("all"); setSearch(""); setRadius(5); }}>Clear filters</button>}</div>}
    </section>
  </>;




  const input = "mt-1.5 w-full rounded-xl border border-slate-200 bg-transparent px-3 py-3 outline-none focus:border-teal-500";
  const mapPage = <section>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-xs font-bold uppercase tracking-[0.18em] text-teal-700">Neighbourhood explorer</p><h1 className="mt-1 text-2xl font-black">Live vendor map</h1><p className={sub}>Vendors sharing a live device location or saved shop pin appear here.</p></div>
      <div className="flex flex-wrap gap-2">
        <button onClick={recenterMap} className="surface rounded-full px-4 py-2 text-xs font-bold text-teal-800"><LocateFixed size={14} className="mr-1 inline" /> Center on my location</button>
        <button
          type="button"
          disabled={vendorRefreshing}
          onClick={() => setVendorRefreshKey(value => value + 1)}
          className="surface rounded-full px-4 py-2 text-xs font-bold text-teal-800 disabled:opacity-60"
        >{vendorRefreshing ? "Refreshing vendors…" : "Refresh vendor locations"}</button>
      </div>
    </div>
    <div className="surface mb-4 grid gap-3 rounded-2xl p-4 sm:grid-cols-3">
      <label className="text-xs font-bold text-slate-600">City
        <select value={mapCity} onChange={event => {
          setMapCity(event.target.value);
          setMapCategory("all");
          setSelectedLiveVendor(null);
          setFocusLocation(null);
        }} className={`${input} mt-2`}>
          {mapCities.map(city => <option key={city} value={city}>{city}</option>)}
          <option value="All cities">All cities</option>
        </select>
      </label>
      <label className="text-xs font-bold text-slate-600">Find a live vendor
        <input value={mapSearch} onChange={event => setMapSearch(event.target.value)} className={`${input} mt-2`} placeholder="Search business, category, or city…" />
      </label>
      <label className="text-xs font-bold text-slate-600">Vendor category
        <select value={mapCategory} onChange={event => setMapCategory(event.target.value)} className={`${input} mt-2`}>
          <option value="all">All categories</option>
          {mapCategories.map(category => <option key={category} value={category}>{category}</option>)}
        </select>
      </label>
    </div>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="muted mr-1 text-xs font-semibold text-slate-500">Search radius</span>
        {RADII.map(r => <button key={r} type="button" aria-label={`Find vendors within ${r} km of my location`} onClick={() => setMapRadius(r)} className={`rounded-full px-4 py-2 text-xs font-bold ${radius === r ? "bg-teal-700 text-white" : "surface text-slate-600"}`}>{r} km</button>)}
      </div>
      <p className="muted text-xs text-slate-500">
        {visibleLiveVendors.length} live vendors shown · Green markers
        {vendorsRefreshedAt ? ` · Refreshed ${new Date(vendorsRefreshedAt).toLocaleTimeString()}` : ""}
      </p>
    </div>
    {liveVendorsError && <p role="alert" className="mb-3 rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">Live vendor discovery is unavailable: {liveVendorsError}</p>}
    {userLocation && <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-950">
      <span>
        <b>{userLocation.accuracy <= MAX_VENDOR_FILTER_ACCURACY_METERS
          ? "Your location filters nearby live vendors."
          : "Approximate device location shown; it is not used to filter vendors."}</b>{" "}
        Coordinates: {userLocation.lat.toFixed(5)}, {userLocation.lng.toFixed(5)}
        {userLocation.accuracy !== null && userLocation.accuracy !== undefined ? ` · ${userLocation.accuracy <= MAX_VENDOR_FILTER_ACCURACY_METERS ? "Accuracy" : "Approximate accuracy"} ±${userLocation.accuracy} m` : ""} · Not sent to the server.
      </span>
      <button onClick={clearUserLocation} className="rounded-lg bg-white px-3 py-2 text-xs font-bold text-emerald-800">Clear location</button>
    </div>}
    {userLocationError && <p role="alert" className="mb-3 rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{userLocationError}</p>}
    {!liveVendorsError && visibleLiveVendors.length === 0 && <p role="status" className="mb-3 rounded-xl bg-slate-100 p-3 text-sm text-slate-600">
      {userLocation && userLocation.accuracy <= MAX_VENDOR_FILTER_ACCURACY_METERS
        ? `Vendor isn't available in your area within ${radius} km right now.`
        : userLocation
          ? "No live vendors match this map view. Your approximate location is shown, but nearby filtering is disabled until a more accurate fix is available."
        : "No live vendors match this city and search right now."}
    </p>}
    <div className="surface relative h-[62vh] min-h-[430px] overflow-hidden rounded-3xl p-2">
      <MapView
        liveVendors={visibleLiveVendors}
        userLocation={userLocation}
        selectedLiveVendor={selectedLiveVendor}
        city={mapCity}
        focusLocation={focusLocation}
        onSelectLiveVendor={setSelectedLiveVendor}
      />
      {selectedLiveVendor && <div className="absolute bottom-3 left-3 right-3 z-[500]">
        <div className="surface rounded-2xl border border-emerald-200 p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-[10px] font-black uppercase text-emerald-800">LIVE VENDOR · {selectedLiveVendor.category}</span>
              <h2 className="mt-1.5 text-lg font-black">{selectedLiveVendor.businessName}</h2>
              <p className="muted text-xs text-slate-500">
                {selectedLiveVendor.city}
                {selectedLiveVendor.locationSource === "shop_pin" ? " · Saved shop pin" : " · Device location"}
                {selectedLiveVendor.distanceKm != null ? ` · ${selectedLiveVendor.distanceKm} km away` : ""}
                {selectedLiveVendor.accuracyMeters != null ? ` · Reported accuracy ±${selectedLiveVendor.accuracyMeters} m` : ""}
              </p>
              <p className="mt-1 flex items-center gap-1 text-xs font-bold text-amber-700">
                <Star size={13} fill="currentColor" /> {selectedLiveVendor.ratingCount ? `${selectedLiveVendor.ratingAverage} / 5 · ${selectedLiveVendor.ratingCount} ratings` : "New vendor · no ratings yet"}
              </p>
              {selectedLiveVendor.description && <p className="muted mt-2 max-w-2xl text-sm text-slate-600">{selectedLiveVendor.description}</p>}
            </div>
            <button aria-label="Close selected live vendor" onClick={() => setSelectedLiveVendor(null)} className="rounded-xl p-2 text-slate-500"><X size={17} /></button>
          </div>
          {selectedLiveVendor.products?.length > 0 && <div className="mt-3 max-h-32 space-y-1.5 overflow-y-auto border-t border-slate-100 pt-2 text-xs">
            {selectedLiveVendor.products.map(prod => (
              <div key={prod.inventoryId} className="flex items-center justify-between gap-2">
                <span className="font-semibold">{prod.name} ({prod.unit})</span>
                <span className="font-bold text-teal-800">₹{prod.sellingPrice}{prod.discountPercent > 0 ? ` (${prod.discountPercent}% off)` : ""} · {prod.inStock ? `Stock: ${prod.stockQuantity}` : "Out of stock"}</span>
              </div>
            ))}
          </div>}
          <div className="mt-3 border-t border-slate-100 pt-3">
            <p className="text-xs font-bold text-slate-600">Rate this vendor</p>
            <div className="mt-1 flex items-center gap-1">
              {[1, 2, 3, 4, 5].map(rating => <button
                key={rating}
                type="button"
                disabled={vendorRatingBusy}
                aria-label={`Rate ${rating} out of 5 stars`}
                onClick={() => rateLiveVendor(rating)}
                className="rounded-lg p-1 text-amber-500 disabled:opacity-50"
              ><Star size={19} fill="currentColor" /></button>)}
              <span className="ml-2 text-xs text-slate-500">{user?.role === "member" ? "Tap a star to rate" : "Sign in as a buyer to rate"}</span>
            </div>
            {vendorRatingError && <p role="alert" className="mt-2 text-xs font-semibold text-rose-700">{vendorRatingError}</p>}
          </div>
          <a href={`https://www.google.com/maps/dir/?api=1&destination=${selectedLiveVendor.lat},${selectedLiveVendor.lng}`} target="_blank" rel="noreferrer" className="mt-3 block w-full rounded-xl bg-emerald-700 py-3 text-center text-sm font-bold text-white">Navigate to vendor</a>
        </div>
      </div>}
    </div>
    <p className="muted mt-4 text-xs text-slate-500">Green markers show active vendors. Blue rings show your GPS accuracy; pale green rings show vendor GPS accuracy. Map tiles © OpenStreetMap contributors.</p>
  </section>;




  const detail = selected && <section className="mx-auto max-w-3xl">
    <BackBtn onClick={() => nav("home")} label="Back to discovery" />
    <div className="surface overflow-hidden rounded-3xl border border-slate-100 bg-white shadow-sm">
      <div className="relative h-64 sm:h-80"><ListingImage item={selected} className="h-full w-full object-cover" /><span className="absolute bottom-4 left-4 rounded-full bg-white px-3 py-1.5 text-xs font-bold">{selected.category}</span></div>
      <div className="p-5 sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div><h1 className="text-2xl font-black">{selected.name}</h1><p className={sub}>{selected.title}</p>
            {selected.isSample && <span className="mt-2 inline-flex rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">Example listing</span>}
          </div>
        </div>
        <p className="mt-5 leading-7 text-slate-600">{selected.description}</p>
        <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-5"><div><p className="text-xs text-slate-500">Price / rate</p><p className="text-xl font-black">{selected.price}</p></div><span className="flex items-center gap-1 text-sm text-slate-500"><MapPin size={15} />{selected.distanceKm == null ? selected.city || "Location not shared" : `${selected.distanceKm} km away`}</span></div>
      </div>
    </div>
    {Number.isFinite(selected.lat) && Number.isFinite(selected.lng) && <div className="surface sticky bottom-0 mt-4 flex items-center border-t border-slate-200 bg-white p-3 md:rounded-2xl md:border">
      <a href={`https://www.google.com/maps/dir/?api=1&destination=${selected.lat},${selected.lng}`} target="_blank" rel="noreferrer" className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-teal-700 py-3.5 text-sm font-bold text-white"><Navigation size={17} /> Navigate to vendor <ExternalLink size={15} /></a>
    </div>}
  </section>;



  const authError = auth.error && <p role="alert" className="text-sm font-semibold text-red-600">{auth.error}</p>;
  const passwordStrength = [
    auth.password.length >= 8,
    /[a-z]/.test(auth.password) && /[A-Z]/.test(auth.password),
    /\d/.test(auth.password),
    /[^A-Za-z0-9]/.test(auth.password),
  ].filter(Boolean).length;
  const passwordStrengthLabel = passwordStrength >= 4 ? "Strong" : passwordStrength >= 3 ? "Good" : passwordStrength >= 2 ? "Fair" : "Add a few character types";
  const loginPage = <section className="mx-auto max-w-md"><div className="surface rounded-3xl border border-slate-100 bg-white p-6 shadow-sm sm:p-8">
    <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-100 text-teal-700">{auth.step === "otp" ? <KeyRound size={26} /> : <Lock size={26} />}</div>
    <p className="mt-5 text-xs font-black uppercase tracking-[0.18em] text-teal-700">{auth.step === "role" ? "Step 3 of 3 · Choose your role" : auth.step === "otp" ? "Step 2 · OTP verification" : auth.mode === "register" ? "Step 1 · Create account" : "OTP sign in"}</p>
    <h1 className="mt-2 text-2xl font-black">{auth.step === "role" ? "How will you use Nearhood?" : auth.step === "otp" ? "Enter 6-digit OTP" : auth.mode === "login" ? "Welcome back" : "Create your account"}</h1>
    <p className={sub}>{auth.step === "role" ? "Pick an option to open your personalized interface." : auth.step === "otp" ? auth.notice : auth.mode === "register" ? "Create your account with an email. We’ll verify it with a 6-digit OTP." : "Enter your credentials to receive a 6-digit login OTP."}</p>
    {auth.step === "creds" ? <>
      <div className="surface mt-5 grid grid-cols-2 gap-1 rounded-xl p-1">{[["login", "Sign in"], ["register", "Create account"]].map(([m, l]) => <button key={m} type="button" onClick={() => { setShowPassword(false); patchAuth({ mode: m, error: "", password: "", passwordConfirm: "" }); }} className={`rounded-lg py-2 text-sm font-bold ${auth.mode === m ? "rounded-lg bg-teal-700 text-white shadow-sm" : "text-slate-500"}`}>{l}</button>)}</div>
      <form onSubmit={submitCreds} className="mt-5 space-y-4">
        <label className="block text-sm font-semibold">Email address<input type="email" required autoComplete="email" value={auth.email} onChange={e => patchAuth({ email: e.target.value, error: "" })} className={input} placeholder="you@example.com" /></label>
        {auth.mode === "register" && <label className="block text-sm font-semibold">Unique username
          <div className="mt-1.5 flex items-center gap-2"><span className="text-lg font-bold text-teal-700">@</span><input type="text" required minLength={3} maxLength={24} pattern="[A-Za-z0-9][A-Za-z0-9_.]{1,22}[A-Za-z0-9]" autoComplete="username" value={auth.username} onChange={event => patchAuth({ username: event.target.value.replace(/[^A-Za-z0-9_.]/g, "").toLowerCase(), error: "" })} className={input} placeholder="choose-a-unique-name" /></div>
          <span className="muted mt-1 block text-xs text-slate-500">3–24 characters; letters, numbers, periods, and underscores. You’ll use this unique @handle on your profile.</span>
        </label>}
        <label className="block text-sm font-semibold">Password
          <span className="relative mt-1.5 block">
            <input type={showPassword ? "text" : "password"} required minLength={8} maxLength={72} autoComplete={auth.mode === "login" ? "current-password" : "new-password"} value={auth.password} onChange={e => patchAuth({ password: e.target.value, error: "" })} className={`${input} pr-12`} placeholder="At least 8 characters" />
            <button type="button" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(value => !value)} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-2 text-slate-500">{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button>
          </span>
        </label>
        {auth.mode === "register" && <>
          <div aria-live="polite" className="space-y-2">
            <div className="flex items-center justify-between text-xs"><span className="font-semibold text-slate-500">Password strength</span><span className={`font-bold ${passwordStrength >= 3 ? "text-emerald-700" : "text-amber-700"}`}>{auth.password ? passwordStrengthLabel : "Use a memorable passphrase"}</span></div>
            <div className="grid grid-cols-4 gap-1" aria-hidden="true">{[1, 2, 3, 4].map(level => <span key={level} className={`h-1.5 rounded-full ${passwordStrength >= level ? passwordStrength >= 3 ? "bg-emerald-500" : "bg-amber-400" : "bg-slate-200"}`} />)}</div>
            <p className="text-xs text-slate-500">Use at least 8 characters. Avoid sharing this password with other sites.</p>
          </div>
          <label className="block text-sm font-semibold">Confirm password
            <span className="relative mt-1.5 block">
              <input type={showPassword ? "text" : "password"} required minLength={8} maxLength={72} autoComplete="new-password" value={auth.passwordConfirm} onChange={e => patchAuth({ passwordConfirm: e.target.value, error: "" })} className={`${input} pr-12`} placeholder="Type your password again" />
              <button type="button" aria-label={showPassword ? "Hide confirmation" : "Show confirmation"} onClick={() => setShowPassword(value => !value)} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-2 text-slate-500">{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button>
            </span>
          </label>
          {auth.passwordConfirm && auth.password !== auth.passwordConfirm && <p className="text-xs font-semibold text-rose-600">Passwords do not match yet.</p>}
        </>}
        {authError}
        <button disabled={auth.busy || (auth.mode === "register" && auth.passwordConfirm.length > 0 && auth.password !== auth.passwordConfirm)} className="w-full rounded-xl bg-teal-700 py-3.5 font-bold text-white shadow-[5px_5px_10px_#c6d0d9,-5px_-5px_10px_#ffffff] transition hover:bg-teal-800 disabled:opacity-40">{auth.busy ? "Please wait…" : auth.mode === "login" ? "Continue with email" : "Create account"}</button>
      </form>
      {auth.mode === "login" && <button type="button" onClick={() => { setRecoveryEmail(auth.email); nav("recovery"); }} className="mt-4 w-full text-center text-sm font-bold text-teal-700">Forgot your password?</button>}
    </> : auth.step === "otp" ? <form onSubmit={submitOtp} className="mt-5 space-y-4">
      <label className="block text-sm font-semibold">6-digit verification code
        <input required minLength={6} maxLength={6} value={auth.otp} onChange={e => patchAuth({ otp: e.target.value.replace(/\D/g, "").slice(0, 6), error: "" })} inputMode="numeric" autoComplete="one-time-code" aria-label="6-digit verification code" placeholder="000000" className={`${input} text-center text-2xl font-black tracking-[0.5em]`} />
      </label>
      {authError}
      <button disabled={auth.busy || auth.otp.length !== 6} className="w-full rounded-xl bg-teal-700 py-3.5 font-bold text-white shadow-[5px_5px_10px_#c6d0d9,-5px_-5px_10px_#ffffff] transition hover:bg-teal-800 disabled:opacity-40">{auth.busy ? "Checking…" : "Verify and continue"}</button>
      <div className="flex items-center justify-between text-sm"><button type="button" onClick={() => patchAuth({ step: "creds", error: "" })} className="font-bold text-slate-500">Change email</button><button type="button" disabled={auth.wait > 0 || auth.busy} onClick={resendOtp} className="font-bold text-teal-700 disabled:opacity-40">{auth.wait > 0 ? `Resend in ${auth.wait}s` : "Resend code"}</button></div>
      {auth.mode === "register" && <p className="text-center text-sm text-slate-500">Already have an account? <button type="button" onClick={() => patchAuth({ mode: "login", step: "creds", password: "", passwordConfirm: "", otp: "", error: "", wait: 0 })} className="font-bold text-teal-700">Sign in instead</button></p>}
    </form> : <div className="mt-5 space-y-3">
      {authError}
      <button type="button" disabled={auth.busy} onClick={() => selectAccountRole("member")} className="w-full rounded-2xl border border-slate-200 p-4 text-left transition hover:border-teal-500 hover:bg-teal-50/60 disabled:opacity-50">
        <b className="block text-base text-slate-900">I&apos;m a User / Customer to buy</b>
        <span className="muted mt-1 block text-xs text-slate-500">Browse nearby live vendors, compare prices, and navigate on the map.</span>
      </button>
      <button type="button" disabled={auth.busy} onClick={() => selectAccountRole("vendor")} className="w-full rounded-2xl border border-slate-200 p-4 text-left transition hover:border-teal-500 hover:bg-teal-50/60 disabled:opacity-50">
        <b className="block text-base text-slate-900">I&apos;m a Vendor</b>
        <span className="muted mt-1 block text-xs text-slate-500">Open the vendor interface, choose item categories independently, list stock, and go LIVE.</span>
      </button>
    </div>}
  </div></section>;

  const vendorDisplayName = user?.display_name || user?.username || "Vendor";
  const vendorProfileReady = Boolean(vendorProfile?.setup_complete);
  const sortedVendorItems = [...vendorItems].sort((first, second) =>
    Date.parse(second.updatedAt || second.createdAt || 0) - Date.parse(first.updatedAt || first.createdAt || 0)
  );
  const latestVendorItemId = sortedVendorItems[0]?.id;
  const vendorDashboard = <section className="mx-auto max-w-6xl">
    <section id="vendor-dashboard-top" className="dashboard-hero scroll-mt-24 rounded-[2rem] bg-gradient-to-br from-blue-700 via-blue-600 to-indigo-600 p-6 text-white shadow-xl sm:p-9">
      <div className="hero-scene" aria-hidden="true"><div className="hero-scene__halo" /><div className="hero-scene__platform" /><div className="hero-scene__shop"><span className="hero-scene__window" /></div><span className="hero-scene__spark" /></div>
      <div className="relative z-10 flex flex-wrap items-start justify-between gap-5">
        <div>
          <p className="text-xs font-black uppercase tracking-[0.18em] text-blue-100">Nearhood vendor workspace</p>
          <h1 className="mt-3 text-3xl font-black sm:text-4xl">Vendor dashboard</h1>
          <p className="mt-2 text-lg font-semibold text-blue-50">Welcome, {vendorDisplayName}</p>
          <p className="mt-1 text-sm text-blue-100">{vendorProfile?.business_name || "Set up your shop and start listing items."}</p>
        </div>
        <button
          type="button"
          disabled={!vendorProfileReady || vendorLiveBusy}
          onClick={vendorLive ? stopVendorGoLive : startVendorGoLive}
          className={`min-w-36 rounded-2xl px-6 py-4 text-sm font-black text-white shadow-lg transition disabled:cursor-not-allowed disabled:opacity-50 ${vendorLive ? "bg-rose-600 hover:bg-rose-700" : "bg-emerald-500 hover:bg-emerald-600"}`}
        >
          {vendorLiveBusy ? "Getting device location…" : vendorLive ? "STOP LIVE" : "GO LIVE"}
        </button>
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/20 pt-4">
        <p className="text-sm text-blue-50">
          {vendorProfileReady
            ? vendorLive ? "Your live location is visible to nearby customers." : "Share your location when you are ready to serve nearby customers."
            : "Complete your shop profile below to list items and enable GO LIVE."}
        </p>
        <button
          type="button"
          onClick={() => navigateVendor("items")}
          className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-blue-700 transition hover:bg-blue-50"
        >
          <Plus size={16} /> List an item
        </button>
      </div>
    </section>
    <div className="mt-5 grid gap-4 sm:grid-cols-2">
      <button type="button" onClick={() => navigateVendor("items")} className="surface rounded-2xl p-5 text-left">
        <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Your catalogue</p>
        <p className="mt-2 text-2xl font-black">{vendorItems.length} items</p>
        <span className="mt-2 inline-flex items-center gap-1 text-sm font-bold text-blue-700">Manage listings <ArrowRight size={15} /></span>
      </button>
      <button type="button" onClick={() => navigateVendor("live")} className="surface rounded-2xl p-5 text-left">
        <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Live location</p>
        <p className={`mt-2 text-2xl font-black ${vendorLive ? "text-emerald-700" : "text-slate-700"}`}>{vendorLive ? "LIVE" : "Offline"}</p>
        <span className="mt-2 inline-flex items-center gap-1 text-sm font-bold text-blue-700">Location settings <ArrowRight size={15} /></span>
      </button>
    </div>
    {vendorDashboardLoading && <p role="status" className="surface rounded-xl p-4 text-sm text-slate-600">Loading your saved vendor data…</p>}
    {vendorDashboardError && <p role="alert" className="mb-4 rounded-xl bg-rose-50 p-4 text-sm font-semibold text-rose-700">{vendorDashboardError}</p>}
    {vendorFormError && <p role="alert" className="mb-4 rounded-xl bg-rose-50 p-4 text-sm font-semibold text-rose-700">{vendorFormError}</p>}
    {!vendorDashboardLoading && user?.role !== "vendor" && <div className="surface rounded-2xl p-6">
      <h2 className="text-lg font-black">Vendor account required</h2>
      <p className={sub}>Sign in with a vendor account to create a business profile and manage inventory.</p>
      <button onClick={() => { patchAuth({ mode: "register", role: "vendor", error: "" }); nav("login"); }} className="mt-4 rounded-xl bg-teal-700 px-5 py-3 text-sm font-bold text-white">Create a vendor account</button>
    </div>}
    {!vendorDashboardLoading && user?.role === "vendor" && !vendorProfileReady && <form id="vendor-profile-setup" onSubmit={saveVendorProfile} className="surface mt-5 scroll-mt-24 rounded-3xl p-5 sm:p-8">
      <p className="text-xs font-black uppercase tracking-[0.16em] text-teal-700">Step 1 · List your business</p>
      <h2 className="mt-2 text-xl font-black">Create your vendor profile</h2>
      <p className={sub}>This is your public vendor identity. Once saved, you can add the items you currently offer.</p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-semibold">Business or vendor name<input required minLength={2} maxLength={80} value={vendorProfileForm.business_name} onChange={setVendorProfileField("business_name")} className={input} placeholder="Your shop or service name" /></label>
        <label className="block text-sm font-semibold">Primary category<select required value={vendorProfileForm.category} onChange={setVendorProfileField("category")} className={input}><option value="">Choose a category</option>{VENDOR_CATEGORIES.map(category => <option key={category} value={category}>{category}</option>)}</select></label>
        <label className="block text-sm font-semibold sm:col-span-2">City<input required minLength={2} maxLength={80} value={vendorProfileForm.city} onChange={setVendorProfileField("city")} className={input} placeholder="Your service city" /></label>
        <label className="block text-sm font-semibold sm:col-span-2">About your business<textarea maxLength={800} rows={3} value={vendorProfileForm.description} onChange={setVendorProfileField("description")} className={input} placeholder="Describe what you offer to neighbours" /></label>
      </div>
      <button disabled={vendorBusy} className="mt-5 w-full rounded-xl bg-teal-700 py-3.5 font-bold text-white disabled:opacity-50">{vendorBusy ? "Saving…" : "Save vendor profile"}</button>
    </form>}
    {!vendorDashboardLoading && vendorProfile?.setup_complete && <>
      <div id="vendor-live" className="surface mt-5 scroll-mt-24 rounded-3xl p-5 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><p className="text-xs font-black uppercase tracking-widest text-teal-700">Live location status</p><h2 className="mt-2 text-xl font-black">{vendorLive ? "Your shop is LIVE on the map" : "Your shop is offline"}</h2><p className="muted mt-1 text-sm text-slate-500">{vendorProfile.business_name} · {vendorProfile.city} · {vendorProfile.category}</p>
            {vendorLive && vendorLiveInfo && <p className="muted mt-2 text-xs text-slate-500">
              {vendorLiveInfo.location_source === "shop_pin" ? "Saved shop pin" : "Device location"}: {Number(vendorLiveInfo.lat).toFixed(5)}, {Number(vendorLiveInfo.lng).toFixed(5)}
              {vendorLocationAccuracy !== null ? ` · Accuracy ±${vendorLocationAccuracy} m` : ""}
              {" · Session renews automatically"}
            </p>}
            {!vendorLive && <p className={sub}>The location and reported accuracy from your device are shared only while live sharing is enabled.</p>}
          </div>
          <span className="rounded-full bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">Profile saved</span>
        </div>
      </div>
      <div className={`surface mt-5 scroll-mt-24 rounded-3xl border p-5 sm:p-7 ${vendorLive ? "border-emerald-300 bg-emerald-50/50" : "border-slate-200"}`}>
        <p className={`text-xs font-black uppercase tracking-widest ${vendorLive ? "text-emerald-700" : "text-slate-500"}`}>
          {vendorLive ? "LIVE · Discoverable by nearby customers" : "OFFLINE · Not sharing your location"}
        </p>
        <p className="muted mt-2 text-sm text-slate-500">Location updates while this dashboard is open. If GPS stops providing fresh fixes, the temporary live listing expires automatically.</p>
        {vendorLiveError && <p role="alert" className="mt-3 rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{vendorLiveError}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => { setShowShopPinPicker(value => !value); setShopPinError(""); }} className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700">
            {showShopPinPicker ? "Close shop pin map" : shopPin ? "Change saved shop pin" : "Set shop pin on map"}
          </button>
          {!vendorLive && shopPin && <button
            type="button"
            disabled={vendorLiveBusy}
            onClick={startVendorShopPinLive}
            className="rounded-xl bg-violet-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50"
          >{vendorLiveBusy ? "Starting…" : "Share saved shop pin (not GPS)"}</button>}
        </div>
        {shopPin && <p className={sub}>Saved shop pin: {shopPin.lat.toFixed(5)}, {shopPin.lng.toFixed(5)}. It is a fixed map point, not a live GPS reading.</p>}
        {showShopPinPicker && <div className="mt-4 rounded-2xl border border-violet-200 bg-violet-50/60 p-4">
          <p className="text-sm font-bold text-violet-950">Choose your shop location</p>
          <p className="mt-1 text-xs text-violet-900">Click the map at your shop. Check that the purple pin is on the correct street before saving.</p>
          {shopPinError && <p role="alert" className="mt-2 text-sm font-semibold text-rose-700">{shopPinError}</p>}
          <div className="mt-3 h-72 overflow-hidden rounded-xl border border-slate-200">
            <MapView
              city={vendorProfile.city || "Meerut"}
              pickedLocation={shopPin}
              pickMode
              onPickLocation={setShopPin}
            />
          </div>
          {shopPin && <p className="mt-2 text-xs font-semibold text-slate-600">Selected: {shopPin.lat.toFixed(5)}, {shopPin.lng.toFixed(5)}</p>}
          <button type="button" disabled={!shopPin || shopPinSaving} onClick={saveShopPin} className="mt-3 w-full rounded-xl bg-violet-700 py-3 font-bold text-white disabled:opacity-50">
            {shopPinSaving ? "Saving shop pin…" : "Save this shop pin"}
          </button>
        </div>}
      </div>
      <div className="surface mt-5 rounded-3xl border border-sky-200 bg-sky-50/60 p-5 sm:p-6">
        <div className="grid gap-5 lg:grid-cols-2">
          <div>
            <h2 className="font-black text-sky-950">Voice or text inventory entry · आवाज़ या टेक्स्ट से सामान जोड़ें</h2>
            <p className="mt-1 text-sm text-sky-900">Speak or type in Hindi or English. हिंदी या अंग्रेज़ी में बोलें या लिखें। Complete items are added automatically; incomplete drafts stay editable for review.</p>
            <p className="mt-2 text-xs text-slate-600">Whisper transcribes recordings locally. The inventory helper extracts item names, stock, units, categories, and stated prices. It never invents missing prices.</p>
            <button type="button" disabled={voiceBusy} onClick={toggleVoiceRecording} className={`mt-4 inline-flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold text-white disabled:opacity-50 ${recordingVoice ? "bg-rose-600" : "bg-sky-700"}`}>
              {recordingVoice ? <><Square size={15} /> Stop recording / रोकें</> : voiceBusy ? "Processing…" : <><Mic size={16} /> Record items / बोलें</>}
            </button>
            {recordingVoice && <p role="status" className="mt-2 text-sm font-semibold text-rose-700">Recording… click Stop recording when finished.</p>}
          </div>
          <form onSubmit={submitInventoryText} className="rounded-2xl bg-white/70 p-4">
            <label htmlFor="inventory-text-entry" className="block text-sm font-bold text-sky-950">Or describe your stock / अपना स्टॉक लिखें</label>
            <textarea
              id="inventory-text-entry"
              value={inventoryText}
              onChange={event => setInventoryText(event.target.value)}
              maxLength={3000}
              rows={4}
              className="mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm"
              placeholder="I have 10 kg potato, 15 kg onion; 5 kg is small onion, 25% cheaper. / मेरे पास दस किलो आलू, पंद्रह किलो प्याज हैं; पांच किलो छोटे प्याज हैं।"
            />
            <button type="submit" disabled={voiceBusy || !inventoryText.trim()} className="mt-2 w-full rounded-xl bg-sky-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">
              {voiceBusy ? "Processing inventory…" : "Extract and fill inventory / सामान भरें"}
            </button>
          </form>
        </div>
        <p className="mt-3 text-xs text-slate-600">Example: “I have 10 kg potato, 15 kg onion, but 5 kg is small-size onion, which is 25% cheaper.” / “मेरे पास दस किलो आलू, पंद्रह किलो प्याज हैं, लेकिन पांच किलो छोटे प्याज हैं।” A stated discount is applied only when a regular selling price is provided. Audio stays on the local backend; Whisper downloads its model on first use.</p>
        {voiceError && <p role="alert" className="mt-3 rounded-xl bg-rose-100 p-3 text-sm font-semibold text-rose-800">{voiceError}</p>}
        {voiceTranscript && <p className="mt-3 rounded-xl bg-white p-3 text-sm text-slate-700"><b>Transcript:</b> {voiceTranscript}</p>}
        {inventoryDrafts.length > 0 && <div id="inventory-draft-review" className="mt-4 space-y-3">
          <h3 className="font-bold text-slate-800">Review extracted items / निकाले गए सामान की जांच करें</h3>
          {inventoryDrafts.map((draft, index) => (
            <div key={`${draft.name}-${index}`} className="grid gap-3 rounded-2xl bg-white p-4 sm:grid-cols-2">
              <label className="text-xs font-bold text-slate-600">Item name
                <input value={draft.name} onChange={event => updateInventoryDraft(index, "name", event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-xs font-bold text-slate-600">Category
                <select value={draft.category_id} onChange={event => updateInventoryDraft(index, "category_id", event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <option value="">Choose category</option>
                  {catalogCategories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
                </select>
              </label>
              <label className="text-xs font-bold text-slate-600">Pack/unit
                <input value={draft.unit} onChange={event => updateInventoryDraft(index, "unit", event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="e.g. 1 kg" />
              </label>
              <label className="text-xs font-bold text-slate-600">Stock quantity
                <input type="number" min="0" step="1" value={draft.quantity} onChange={event => updateInventoryDraft(index, "quantity", event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-xs font-bold text-slate-600">MRP (₹)
                <input type="number" min="0.01" step="0.01" value={draft.mrp} onChange={event => updateInventoryDraft(index, "mrp", event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-xs font-bold text-slate-600">Selling price (₹)
                <input type="number" min="0.01" step="0.01" value={draft.selling_price} onChange={event => updateInventoryDraft(index, "selling_price", event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <div className="flex gap-2 sm:col-span-2">
                <button type="button" disabled={!isInventoryDraftComplete(draft) || vendorBusy} onClick={() => saveInventoryDraft(index)} className="flex-1 rounded-lg bg-teal-700 px-3 py-2.5 text-sm font-bold text-white disabled:opacity-50">
                  {savingDraftIndex === index ? "Adding…" : "Add to inventory"}
                </button>
                <button type="button" onClick={() => setInventoryDrafts(current => current.filter((_, draftIndex) => draftIndex !== index))} className="rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-700">Discard</button>
              </div>
            </div>
          ))}
        </div>}
      </div>
      <form id="vendor-inventory" onSubmit={addVendorItem} className="surface mt-5 scroll-mt-24 rounded-3xl p-5 sm:p-7">
        <p className="text-xs font-black uppercase tracking-widest text-teal-700">Step 2 · Manage your inventory</p>
        <h2 className="mt-2 text-xl font-black">{editingInventoryId ? "Edit inventory item" : "Add a product to your inventory"}</h2>
        <p className={sub}>{editingInventoryId ? "Update product details, pricing, or stock. Changes to shared catalogue items are saved to your vendor listing only." : "Choose a catalogue item or add a new product, then enter your price and available stock."}</p>
        <label className="mt-5 block text-sm font-semibold">Product category
          <select
            required
            value={vendorItemForm.category_id}
            onChange={event => {
              setVendorItemForm(curr => ({ ...curr, category_id: event.target.value }));
              setSelectedCatalogProduct(null);
            }}
            className={input}
          >
            <option value="">Choose a category</option>
            {catalogCategories.map(category => (
              <option key={category.id} value={category.id}>
                {category.name} · {category.productCount} {category.productCount === 1 ? "product" : "products"}
              </option>
            ))}
          </select>
        </label>
        {(() => {
          const matches = catalogueProducts.filter(item => {
            const matchesCat = !vendorItemForm.category_id || String(item.category?.id || "") === String(vendorItemForm.category_id);
            return matchesCat;
          });
          return (
            <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-bold text-slate-700">
                  {selectedCatalogProduct ? `Selected product: ${selectedCatalogProduct.name} (${selectedCatalogProduct.unit})` : `Catalogue products (${matches.length})`}
                </p>
                <button type="button" onClick={() => { setCreatingNewCatalogProduct(v => !v); setSelectedCatalogProduct(null); }} className="rounded-lg px-3 py-2 text-xs font-bold text-teal-800 hover:bg-teal-50">
                  {creatingNewCatalogProduct ? "Choose from catalogue" : "Product not listed? Add new"}
                </button>
              </div>
              {catalogueError && <p role="alert" className="mt-3 text-sm font-semibold text-rose-700">{catalogueError}</p>}
              {!creatingNewCatalogProduct && matches.length > 0 && (
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {matches.map(item => (
                    <button key={item.id} type="button" onClick={() => {
                      const imageUrl = item.imageUrl || vendorItemForm.image_url;
                      setSelectedCatalogProduct({ id: item.id, name: item.name, unit: item.unit });
                      setImageInputMode(imageInputModeFor(imageUrl));
                      setVendorItemForm(curr => ({
                        ...curr,
                        category_id: String(item.category?.id || curr.category_id || ""),
                        name: item.name,
                        brand: item.brand || curr.brand,
                        unit: item.unit || curr.unit,
                        description: item.description || curr.description,
                        image_url: imageUrl,
                      }));
                    }} className={`rounded-xl border bg-white p-3 text-left transition ${selectedCatalogProduct?.id === item.id ? "border-teal-600 ring-2 ring-teal-100" : "border-slate-200 hover:border-teal-300"}`}>
                      <b className="block text-sm text-slate-800">{item.name}</b>
                      <span className="muted mt-1 block text-xs text-slate-500">
                        Brand: {item.brand || "Unbranded"} · Pack size: {item.unit}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {!creatingNewCatalogProduct && !catalogueError && matches.length === 0 && (
                <p className="muted mt-3 text-sm text-slate-500">
                  {vendorItemForm.category_id ? "No products in this category yet. Add a new product to continue." : "Choose a category to browse products, or add a new product."}
                </p>
              )}
            </div>
          );
        })()}
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          {(!selectedCatalogProduct || editingInventoryId) && <>
            <label className="block text-sm font-semibold">Product name<input required minLength={2} maxLength={140} value={vendorItemForm.name} onChange={setVendorItemField("name")} className={input} placeholder="e.g. Fresh tomatoes" /></label>
            <label className="block text-sm font-semibold">Brand (optional)<input maxLength={80} value={vendorItemForm.brand} onChange={setVendorItemField("brand")} className={input} placeholder="e.g. Local Harvest" /></label>
            <label className="block text-sm font-semibold">Pack size or unit<input required maxLength={40} value={vendorItemForm.unit} onChange={setVendorItemField("unit")} className={input} placeholder="e.g. 1 kg, 500 ml, 1 piece" /></label>
            <label className="block text-sm font-semibold sm:col-span-2">Product description (optional)<textarea maxLength={1200} rows={3} value={vendorItemForm.description} onChange={setVendorItemField("description")} className={input} placeholder="Describe the product for nearby customers" /></label>
          </>}
          <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:col-span-2 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <p className="text-sm font-semibold">Product image</p>
              <div role="group" aria-label="Choose a product image source" className="mt-2 flex gap-2">
                <button
                  type="button"
                  aria-pressed={imageInputMode === "file"}
                  onClick={() => selectImageInputMode("file")}
                  disabled={imageUploading}
                  className={`rounded-lg px-4 py-2 text-sm font-bold ${imageInputMode === "file" ? "bg-teal-700 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
                >Choose file</button>
                <button
                  type="button"
                  aria-pressed={imageInputMode === "url"}
                  onClick={() => selectImageInputMode("url")}
                  disabled={imageUploading}
                  className={`rounded-lg px-4 py-2 text-sm font-bold ${imageInputMode === "url" ? "bg-teal-700 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
                >Image URL</button>
              </div>
              {imageInputMode === "file" ? (
                <label className="mt-3 block text-sm font-semibold">Upload or change product image
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    onChange={uploadVendorImage}
                    disabled={imageUploading}
                    className={`${input} file:mr-3 file:rounded-lg file:border-0 file:bg-teal-700 file:px-3 file:py-2 file:text-xs file:font-bold file:text-white`}
                  />
                  <span className="mt-1 block text-xs font-normal text-slate-500">PNG, JPEG, GIF, or WebP · maximum 5 MB</span>
                </label>
              ) : (
                <label className="mt-3 block text-sm font-semibold">Paste an image URL
                  <input type="url" maxLength={500} value={vendorItemForm.image_url} onChange={setVendorItemField("image_url")} className={input} placeholder="https://example.com/image.jpg" />
                </label>
              )}
            </div>
            {imageUploading && <p role="status" className="text-sm font-semibold text-teal-700">Uploading image…</p>}
            {imageUploadError && <p role="alert" className="text-sm font-semibold text-rose-700 sm:col-span-2">{imageUploadError}</p>}
            {vendorItemForm.image_url && <div className="flex items-center gap-3 sm:col-span-2">
              <img src={imageUrlForBrowser(vendorItemForm.image_url)} alt="Product image preview" className="h-20 w-20 rounded-lg border border-slate-200 object-cover" />
              <button type="button" onClick={() => setVendorItemForm(current => ({ ...current, image_url: "" }))} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700">Remove image</button>
            </div>}
          </div>
          <label className="block text-sm font-semibold">Maximum retail price (MRP)<input type="number" min="0.01" step="0.01" required value={vendorItemForm.mrp} onChange={setVendorItemField("mrp")} className={input} placeholder="₹0.00" /></label>
          <label className="block text-sm font-semibold">Your selling price<input type="number" min="0.01" max={vendorItemForm.mrp || undefined} step="0.01" required value={vendorItemForm.selling_price} onChange={setVendorItemField("selling_price")} className={input} placeholder="₹0.00" /></label>
          <label className="block text-sm font-semibold">Stock quantity<input type="number" min="0" max="100000" step="1" required value={vendorItemForm.quantity} onChange={setVendorItemField("quantity")} className={input} placeholder="0" /></label>
        </div>
        {vendorFormError && <p role="alert" className="mt-4 rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{vendorFormError}</p>}
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <button disabled={vendorBusy} className="rounded-xl bg-teal-700 py-3.5 font-bold text-white disabled:opacity-50">{vendorBusy ? "Saving…" : editingInventoryId ? "Save inventory changes" : "Save product and stock"}</button>
          {editingInventoryId && <button type="button" onClick={cancelInventoryEdit} className="rounded-xl border border-slate-300 py-3.5 font-bold text-slate-700">Cancel edit</button>}
        </div>
      </form>
      <div className="mt-7">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div><h2 className="text-lg font-black">Your inventory</h2><p className={sub}>Items are sorted by most recently added or updated.</p></div>
          <span className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700">{vendorItems.length} items</span>
        </div>
        {vendorItems.length > 0 && <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-100 px-4 py-3">
          <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
            <input
              type="checkbox"
              aria-label="Select all inventory items"
              checked={selectedInventoryIds.length === vendorItems.length}
              onChange={event => setSelectedInventoryIds(event.target.checked ? vendorItems.map(item => item.id) : [])}
              className="h-4 w-4 accent-teal-700"
            />
            Select all
          </label>
          <button type="button" disabled={!selectedInventoryIds.length || vendorBusy} onClick={removeSelectedVendorItems} className="rounded-lg bg-rose-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
            Remove selected ({selectedInventoryIds.length})
          </button>
        </div>}
        {vendorItems.length ? <div className="grid gap-3 sm:grid-cols-2">{sortedVendorItems.map(item => {
          const itemUpdated = item.createdAt && item.updatedAt
            && Date.parse(item.updatedAt) - Date.parse(item.createdAt) > 1000;
          return <article key={item.id} className="surface rounded-2xl p-4">
            {item.image && <img src={item.image} alt={item.title} className="mb-3 h-36 w-full rounded-xl object-cover" />}
            <div className="flex items-start justify-between gap-3">
              <label className="flex items-start gap-3">
                <input
                  type="checkbox"
                  aria-label={`Select ${item.title}`}
                  checked={selectedInventoryIds.includes(item.id)}
                  onChange={event => setSelectedInventoryIds(current => event.target.checked
                    ? [...current, item.id]
                    : current.filter(id => id !== item.id))}
                  className="mt-1 h-4 w-4 accent-teal-700"
                />
                <span className="min-w-0">
                  <span className="rounded-full bg-teal-50 px-2.5 py-1 text-[10px] font-black uppercase text-teal-800">{item.category}</span>
                  <span className="mt-3 block font-black">{item.title}</span>
                  <span className="muted mt-1 line-clamp-2 block text-sm text-slate-500">{item.description}</span>
                </span>
              </label>
              {item.id === latestVendorItemId && <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-black uppercase text-amber-900">{itemUpdated ? "Latest updated" : "Latest added"}</span>}
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 text-sm">
              <span className="font-bold">{item.price}</span>
              <span className="muted text-xs text-slate-500">Available: {item.quantity}</span>
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <span className="text-xs text-slate-500">
                {item.updatedAt ? `${itemUpdated ? "Updated" : "Added"} ${new Date(item.updatedAt).toLocaleString()}` : "Saved inventory item"}
              </span>
              <div className="flex gap-2">
                <button type="button" onClick={() => editVendorItem(item)} className="rounded-lg px-3 py-2 text-xs font-bold text-teal-800 hover:bg-teal-50">Edit</button>
                <button type="button" onClick={() => removeVendorItem(item)} aria-label={`Remove ${item.title}`} className="rounded-lg px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-50">Remove</button>
              </div>
            </div>
          </article>;
        })}</div> : <div className="surface rounded-2xl p-6 text-center"><p className="font-bold">No items listed yet</p><p className={sub}>Add your first item above. It will be saved to your vendor account.</p></div>}
      </div>
    </>}
  </section>;

  const profileTitle = user?.display_name || "Set your display name";
  const profileAvatar = profileForm.image
    ? <img src={profileForm.image} alt={`${profileTitle}'s profile`} className="h-full w-full rounded-full object-cover" />
    : <UserRound size={32} />;
  const profile = <section className="mx-auto max-w-2xl">
    <div className="mb-5"><p className="text-xs font-bold uppercase tracking-[0.18em] text-teal-700">Your neighbourhood identity</p><h1 className="mt-1 text-2xl font-black">Profile</h1><p className={sub}>Manage how you appear to the Nearhood community.</p></div>
    <div className="surface rounded-[2rem] p-6 sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-full bg-teal-100 text-teal-800 shadow-[inset_4px_4px_8px_#c4cdd6,inset_-4px_-4px_8px_#ffffff]">{profileAvatar}</div>
          <div><h2 className="text-xl font-black">{profileTitle}</h2>{user && <><p className="mt-1 text-sm font-semibold text-teal-700">{user.username ? `@${user.username}` : "Username not set"}</p><p className={sub}>{user.email}</p></>}</div>
        </div>
        {user && <button onClick={() => {
          setProfileForm(current => ({ ...current, name: user.display_name || "" }));
          setProfileEditing(true);
          setProfileSaved(false);
          setProfileImageError("");
        }} className="surface rounded-xl px-4 py-2.5 text-sm font-bold text-teal-800">Edit profile</button>}
      </div>
      {profileSaved && <p role="status" className="mt-4 text-xs font-semibold text-emerald-700">Your display name is saved to your account.</p>}
      {user && <dl className="mt-7 grid gap-3 sm:grid-cols-2">
        <div className="surface rounded-xl p-4"><dt className="text-xs font-semibold text-slate-500">Display name</dt><dd className="mt-1 font-bold">{user.display_name || "Not set"}</dd></div>
        <div className="surface rounded-xl p-4"><dt className="text-xs font-semibold text-slate-500">Username</dt><dd className="mt-1 font-bold">{user.username ? `@${user.username}` : "Not set"}</dd></div>
        <div className="surface rounded-xl p-4"><dt className="text-xs font-semibold text-slate-500">Email</dt><dd className="mt-1 break-all font-bold">{user.email}</dd></div>
        <div className="surface rounded-xl p-4"><dt className="text-xs font-semibold text-slate-500">Account type</dt><dd className="mt-1 font-bold capitalize">{user.role}</dd></div>
      </dl>}
      {user?.role === "vendor" && <button onClick={() => nav("vendor")} className="mt-5 w-full rounded-xl bg-teal-700 py-3 font-bold text-white">Open vendor dashboard</button>}
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        {authRestoring ? <p role="status" className="surface rounded-xl py-3 text-center text-sm text-slate-500">Checking your sign-in…</p> : user ? <button onClick={logout} className="surface flex items-center justify-center gap-2 rounded-xl py-3 font-bold"><LogOut size={17} /> Sign out</button> : <button onClick={() => nav("login")} className="rounded-xl bg-teal-700 py-3 font-bold text-white">Sign in or create account</button>}
        <button onClick={() => setDark(v => !v)} className="surface flex items-center justify-center gap-2 rounded-xl py-3 font-bold"><span className="flex items-center gap-2">{dark ? <Sun size={18} /> : <Moon size={18} />} Appearance</span><span className="text-xs text-slate-500">{dark ? "Dark" : "Light"}</span></button>
      </div>
      {user && <p className="muted mt-5 text-xs leading-5 text-slate-500">Your username and display name are saved to your account. Your profile photo is kept in this browser.</p>}
    </div>
  </section>;

  const profileEdit = <section className="mx-auto max-w-xl">
    <BackBtn onClick={() => setProfileEditing(false)} label="Back to profile" />
    <form onSubmit={saveProfile} className="surface rounded-[2rem] p-6 sm:p-8">
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-teal-700">Personalize your page</p><h1 className="mt-2 text-2xl font-black">Edit profile</h1>
      <div className="mt-6 flex flex-col items-center">
        <div className="flex h-28 w-28 items-center justify-center overflow-hidden rounded-full bg-teal-100 text-teal-800 shadow-[inset_5px_5px_10px_#c4cdd6,inset_-5px_-5px_10px_#ffffff]">{profileAvatar}</div>
        <input ref={profileImageInput} type="file" accept="image/*" onChange={handleProfileImage} className="sr-only" />
        <button type="button" onClick={() => profileImageInput.current?.click()} className="surface mt-4 inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-teal-800"><Camera size={16} /> Choose profile photo</button>
        <p className="muted mt-2 text-xs text-slate-500">Image is resized and saved locally in this browser.</p>
        {profileImageError && <p role="alert" className="mt-2 text-sm font-semibold text-rose-700">{profileImageError}</p>}
      </div>
      <div className="mt-6 space-y-4">
        <label className="block text-sm font-semibold">Display name<input required maxLength={60} value={profileForm.name} onChange={updateProfileField("name")} className={input} placeholder="How neighbours should address you" /></label>
      </div>
      <div className="mt-6 flex gap-3"><button type="button" onClick={() => setProfileEditing(false)} className="surface flex-1 rounded-xl py-3 font-bold">Cancel</button><button type="submit" className="flex-1 rounded-xl bg-teal-700 py-3 font-bold text-white">Save profile</button></div>
    </form>
  </section>;

  const recoveryPage = <section className="mx-auto max-w-lg">
    <BackBtn onClick={() => nav("login")} label="Back to sign in" />
    <div className="surface rounded-[2rem] p-6 sm:p-8">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-800"><KeyRound size={26} /></div>
      <p className="mt-5 text-xs font-black uppercase tracking-[0.18em] text-amber-800">Account recovery</p>
      <h1 className="mt-2 text-2xl font-black">Forgot your password?</h1>
      <p className={sub}>We can’t reset passwords yet. The current API has no password-reset endpoint, and registration email codes are only for initial account verification.</p>
      {recoveryEmail && <p className="surface mt-5 rounded-xl p-3 text-sm"><span className="font-semibold text-slate-500">Account email</span><br /><span className="font-bold">{recoveryEmail}</span></p>}
      <div className="mt-5 rounded-2xl bg-amber-50 p-4 text-sm leading-6 text-amber-950"><b>For account safety, no reset email will be sent from this screen.</b> Enabling password reset requires a backend route that verifies a recovery token and updates the stored password.</div>
      <button onClick={() => nav("login")} className="mt-6 w-full rounded-xl bg-teal-700 py-3.5 font-bold text-white">Return to sign in</button>
    </div>
  </section>;

  const views = { home, map: mapPage, detail, profile: profileEditing ? profileEdit : profile, vendor: vendorDashboard, login: loginPage, recovery: recoveryPage };

  return <main className="app-shell min-h-screen pb-24 md:pb-8">
    {user?.role === "vendor" ? <>
      <aside className="surface fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-slate-200 bg-white p-5 md:flex">
        <button onClick={() => navigateVendor("dashboard")} className="flex items-center gap-3 text-left">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-600 text-white"><MapPin size={22} /></span>
          <span><b className="block text-lg font-black">Nearhood</b><span className="text-xs font-semibold text-slate-500">Vendor workspace</span></span>
        </button>
        <div className="mt-8 rounded-2xl bg-blue-50 p-4">
          <p className="text-xs font-bold uppercase tracking-wider text-blue-700">Signed in as</p>
          <p className="mt-1 truncate font-black text-slate-800">{vendorDisplayName}</p>
        </div>
        <nav aria-label="Vendor navigation" className="mt-6 space-y-2">
          <button onClick={() => navigateVendor("dashboard")} aria-current={active === "vendor" ? "page" : undefined} className={`flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-sm font-bold ${active === "vendor" ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50"}`}><Home size={18} /> Dashboard</button>
          <button onClick={() => navigateVendor("items")} className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-sm font-bold text-slate-600 hover:bg-slate-50"><ShoppingBasket size={18} /> Item listing</button>
          <button onClick={() => navigateVendor("live")} className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-sm font-bold text-slate-600 hover:bg-slate-50"><LocateFixed size={18} /> GO LIVE</button>
          <button onClick={() => navigateVendor("account")} aria-current={active === "profile" ? "page" : undefined} className={`flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-sm font-bold ${active === "profile" ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50"}`}><UserRound size={18} /> Account</button>
        </nav>
        <button onClick={logout} className="mt-auto flex items-center gap-3 rounded-xl px-4 py-3 text-left text-sm font-bold text-slate-600 hover:bg-slate-50"><LogOut size={18} /> Sign out</button>
      </aside>
      <div className="min-w-0 md:pl-64">
        <header className="surface sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur md:hidden">
          <button onClick={() => navigateVendor("dashboard")} className="flex items-center gap-2 text-left">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600 text-white"><MapPin size={19} /></span>
            <span><b className="block text-sm font-black">Vendor dashboard</b><span className="block max-w-36 truncate text-xs text-slate-500">{vendorDisplayName}</span></span>
          </button>
          <button onClick={logout} aria-label="Sign out" className="rounded-xl p-2 text-slate-600"><LogOut size={19} /></button>
        </header>
        <div className="mx-auto max-w-6xl px-4 py-5 sm:px-6 sm:py-8">{views[active] || vendorDashboard}</div>
      </div>
      <nav aria-label="Vendor navigation" className="surface fixed inset-x-0 bottom-0 z-30 grid grid-cols-3 border-t border-slate-200 bg-white/95 px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 backdrop-blur md:hidden">
        <button onClick={() => navigateVendor("dashboard")} className={`flex min-h-12 flex-col items-center justify-center gap-1 text-[11px] font-semibold ${active === "vendor" ? "text-blue-700" : "text-slate-400"}`}><Home size={20} />Dashboard</button>
        <button onClick={() => navigateVendor("items")} className="flex min-h-12 flex-col items-center justify-center gap-1 text-[11px] font-semibold text-slate-400"><ShoppingBasket size={20} />Items</button>
        <button onClick={() => navigateVendor("live")} className="flex min-h-12 flex-col items-center justify-center gap-1 text-[11px] font-semibold text-emerald-700"><LocateFixed size={20} />GO LIVE</button>
      </nav>
    </> : <>
      {topbar}
      <div className="mx-auto max-w-6xl px-4 py-5 sm:px-6 sm:py-8">{views[active]}</div>
      <BottomNav active={active} setActive={nav} />
    </>}
    {toast && <div role="status" className="fixed bottom-24 left-1/2 z-[1000] -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white shadow-xl md:bottom-6">{toast}</div>}
    {loading && <div className="fixed bottom-24 right-4 z-20 rounded-full bg-white px-3 py-2 text-xs text-slate-500 shadow md:bottom-5">Connecting to Nearhood API…</div>}
    {locationPrompt && user?.role !== "vendor" && <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-slate-950/50 p-4" role="presentation">
      <section role="dialog" aria-modal="true" aria-labelledby="location-permission-title" className="surface w-full max-w-md rounded-3xl p-6 sm:p-8">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-100 text-teal-800"><LocateFixed size={26} /></div>
        <p className="mt-5 text-xs font-black uppercase tracking-[0.18em] text-teal-700">Optional location feature</p>
        <h2 id="location-permission-title" className="mt-2 text-2xl font-black">Find local vendors around you</h2>
        <p className={sub}>Allow your browser to share this device’s current location once. It will appear on this map and help show nearby vendors. The coordinates stay in this page and are not sent to our server.</p>
        {userLocationError && <p role="alert" className="mt-4 rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{userLocationError}</p>}
        <button onClick={requestUserLocation} className="mt-6 w-full rounded-xl bg-teal-700 py-3.5 font-bold text-white">Allow location and open map</button>
        <button onClick={() => { setLocationPrompt(false); setUserLocationError(""); }} className="mt-3 w-full rounded-xl py-3 text-sm font-bold text-slate-600">Not now</button>
      </section>
    </div>}
  </main>;
}
