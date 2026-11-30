/**
 * ==========================================================================
 * SHARED JAVASCRIPT UTILITIES - HEURES MENSUELLES
 * ==========================================================================
 */

const MOIS_NOMS = [
  "Janvier", "Février", "Mars", "Avril", "Mai", "Juin",
  "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"
];

const MOIS_COURTS = [
  "Jan", "Fév", "Mar", "Avr", "Mai", "Jun",
  "Jul", "Aoû", "Sep", "Oct", "Nov", "Déc"
];

const ABSENCE_TYPES = {
  travail: { label: "Travail", code: "T", icon: "🔨" },
  ferie: { label: "Férié", code: "F", icon: "🇧🇪" },
  conge: { label: "Congé", code: "CP", icon: "🏖️" },
  maladie: { label: "Maladie", code: "M", icon: "🏥" },
  intemperies: { label: "Intempéries", code: "INT", icon: "🌧️" },
  rcr: { label: "Repos RCR", code: "RCR", icon: "🛋️" }
};
const TYPE_OPTIONS = ABSENCE_TYPES;

if (typeof window !== "undefined") {
  window.MOIS_NOMS = MOIS_NOMS;
  window.MOIS_COURTS = MOIS_COURTS;
  window.ABSENCE_TYPES = ABSENCE_TYPES;
  window.TYPE_OPTIONS = TYPE_OPTIONS;
}

// Valeurs neutres : les vraies (nom, e-mail, plaques…) sont dans les Paramètres,
// enregistrés sur le Pi, et jamais dans le code publié.
const DEFAULT_CONFIG = {
  plaques: [],
  chantiers: [],
  email_destinataire: "",
  nom_destinataire: "",
  heures_normales_par_jour: 8,
  tarif_km_chauffeur: 0,
  tarif_km_accompagnateur: 0,
  km_aller_retour: true,
  nom_entreprise: "",
  logo_entreprise: "",
  nom_ouvrier_defaut: "",
  prenom_ouvrier_defaut: "",
  ouvriers: [],
  gemini_api_key: ""
};

/**
 * ==========================================================================
 * SUPABASE CLOUD SYNCHRONIZATION
 * ==========================================================================
 */
// Synchronisation hébergée sur le Raspberry Pi (MadPI), voir pi-sync.js
const DEFAULT_SUPABASE_URL = location.origin;
const DEFAULT_SUPABASE_KEY = "madpi";

let _supabaseClient = null;
let _cloudSyncTimeout = null;

function cleanSupabaseUrl(url) {
  if (!url) return "";
  let cleaned = String(url).trim();
  cleaned = cleaned.replace(/\/rest\/v1\/?$/i, "");
  cleaned = cleaned.replace(/\/+$/, "");
  return cleaned;
}

function getSupabaseCredentials() {
  return { url: DEFAULT_SUPABASE_URL, key: DEFAULT_SUPABASE_KEY };
}

function getSupabaseClient() {
  if (_supabaseClient) return _supabaseClient;
  const { url, key } = getSupabaseCredentials();
  if (typeof supabase !== "undefined" && supabase.createClient && url && key) {
    try {
      _supabaseClient = supabase.createClient(url, key);
    } catch (e) {
      console.warn("Impossible d'initialiser le client Supabase:", e);
    }
  }
  return _supabaseClient;
}

function resetSupabaseClient() {
  _supabaseClient = null;
  return getSupabaseClient();
}

function updateCloudStatusBadge(status = "connected", tooltip = "Synchronisé avec le Pi") {
  const dot = document.getElementById("navCloudStatusDot");
  const icon = document.getElementById("navCloudIcon");
  const btn = document.getElementById("navCloudSyncBtn");
  if (!dot || !btn) return;

  dot.className = `cloud-status-dot ${status}`;
  btn.title = tooltip;

  if (icon) {
    if (status === "syncing") {
      icon.classList.add("is-spinning");
    } else {
      icon.classList.remove("is-spinning");
    }
  }
}

async function testSupabaseConnection() {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, message: "Module de synchronisation non chargé." };
  }
  try {
    const { data, error } = await client.from("app_config").select("id").limit(1);
    if (error) throw error;
    return { ok: true, message: "Connexion réussie au Pi !" };
  } catch (err) {
    console.error("Erreur test Supabase:", err);
    return { ok: false, message: err.message || "Erreur de connexion au Pi." };
  }
}

async function cloudSaveConfig(config) {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    const { error } = await client.from("app_config").upsert({
      id: "main",
      data: config,
      updated_at: new Date().toISOString()
    });
    if (error) throw error;
    return true;
  } catch (e) {
    console.warn("Échec sauvegarde config cloud:", e);
    return false;
  }
}

async function cloudFetchConfig() {
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const { data, error } = await client.from("app_config").select("data").eq("id", "main").maybeSingle();
    if (error) throw error;
    if (data && data.data) {
      return data.data;
    }
  } catch (e) {
    console.warn("Échec chargement config cloud:", e);
  }
  return null;
}

async function cloudSaveFeuille(key, formData) {
  if (key) retirerSuppressionEnAttente(key);   // la feuille existe de nouveau : plus rien à supprimer
  const client = getSupabaseClient();
  if (!client || !key || !formData) return false;
  try {
    const parts = key.split("_");
    const mois = parseInt(formData.mois !== undefined ? formData.mois : parts[2]);
    const annee = parseInt(formData.annee !== undefined ? formData.annee : parts[3]);
    const now = new Date().toISOString();
    formData._updated_at = now;

    // S'assurer que le cache local a également l'horodatage
    try {
      localStorage.setItem(key, JSON.stringify(formData));
    } catch (e) {}

    const { error } = await client.from("feuilles_heures").upsert({
      key: key,
      mois: isNaN(mois) ? null : mois,
      annee: isNaN(annee) ? null : annee,
      nom: (formData.nom || "").trim(),
      prenom: (formData.prenom || "").trim(),
      data: formData,
      updated_at: now
    });
    if (error) throw error;
    return true;
  } catch (e) {
    console.warn(`Échec sauvegarde cloud pour ${key}:`, e);
    return false;
  }
}

let _pendingSave = null;

function debouncedCloudSave(key, formData, delay = 1200) {
  if (_cloudSyncTimeout) clearTimeout(_cloudSyncTimeout);
  // Une autre feuille attendait encore son envoi : on l'envoie tout de suite
  if (_pendingSave && _pendingSave.key !== key) cloudSaveFeuille(_pendingSave.key, _pendingSave.data);
  _pendingSave = { key, data: formData };
  updateCloudStatusBadge("syncing", "Sauvegarde cloud en cours...");

  _cloudSyncTimeout = setTimeout(async () => {
    _cloudSyncTimeout = null;
    _pendingSave = null;
    const success = await cloudSaveFeuille(key, formData);
    if (success) {
      updateCloudStatusBadge("connected", "Toutes les modifications sont synchronisées sur le Pi");
    } else {
      updateCloudStatusBadge("error", "Erreur lors de la synchronisation avec le Pi");
    }
  }, delay);
}

/*
 * Suppressions en attente : si le Pi est injoignable au moment d'une suppression
 * (ou d'un déplacement de page), la suppression est mémorisée et renvoyée à la
 * prochaine synchronisation. Sans cela, l'ancienne feuille revenait du Pi.
 */
const CLE_SUPPRESSIONS = "heures_suppressions_en_attente";

function lireSuppressionsEnAttente() {
  try {
    const l = JSON.parse(localStorage.getItem(CLE_SUPPRESSIONS) || "[]");
    return Array.isArray(l) ? l.filter(s => s && s.key) : [];
  } catch (e) { return []; }
}

function ecrireSuppressionsEnAttente(liste) {
  if (liste.length) localStorage.setItem(CLE_SUPPRESSIONS, JSON.stringify(liste));
  else localStorage.removeItem(CLE_SUPPRESSIONS);
}

function ajouterSuppressionEnAttente(key) {
  const liste = lireSuppressionsEnAttente().filter(s => s.key !== key);
  liste.push({ key, at: new Date().toISOString() });
  ecrireSuppressionsEnAttente(liste);
}

function retirerSuppressionEnAttente(key) {
  const liste = lireSuppressionsEnAttente();
  if (liste.some(s => s.key === key)) ecrireSuppressionsEnAttente(liste.filter(s => s.key !== key));
}

// Une feuille recréée sur cet appareil depuis sa suppression n'est plus à supprimer
function suppressionsToujoursValables() {
  const liste = lireSuppressionsEnAttente();
  const valables = liste.filter(s => localStorage.getItem(s.key) === null);
  if (valables.length !== liste.length) ecrireSuppressionsEnAttente(valables);
  return valables;
}

async function envoyerSuppressionsEnAttente(client) {
  const reste = [];
  let envoyees = 0;
  for (const s of suppressionsToujoursValables()) {
    try {
      const { error } = await client.from("feuilles_heures").delete().eq("key", s.key);
      if (error) throw error;
      envoyees++;
    } catch (e) {
      reste.push(s);
    }
  }
  ecrireSuppressionsEnAttente(reste);
  return envoyees;
}

async function cloudDeleteFeuille(key) {
  if (!key) return false;
  const client = getSupabaseClient();
  if (!client) { ajouterSuppressionEnAttente(key); return false; }
  try {
    const { error } = await client.from("feuilles_heures").delete().eq("key", key);
    if (error) throw error;
    retirerSuppressionEnAttente(key);
    return true;
  } catch (e) {
    console.warn(`Échec suppression cloud ${key} (renvoyée à la prochaine synchronisation):`, e);
    ajouterSuppressionEnAttente(key);
    return false;
  }
}

function hasPendingCloudSave() {
  return !!_pendingSave;
}

// Annule l'envoi différé d'une feuille (ex. : elle vient d'être déplacée vers une autre période).
function cancelPendingCloudSave(key) {
  if (!_pendingSave || (key && _pendingSave.key !== key)) return;
  if (_cloudSyncTimeout) clearTimeout(_cloudSyncTimeout);
  _cloudSyncTimeout = null;
  _pendingSave = null;
}

/**
 * Page actuellement ouverte dans la feuille d'heures (index.html).
 * L'import photo s'y range toujours, quelle que soit la date lue sur l'image.
 * Renvoie { key, mois, annee, nom, prenom }.
 */
function getPageOuverte() {
  let periode = null;
  try { periode = JSON.parse(localStorage.getItem("heures_active_periode") || "null"); } catch (e) {}
  const now = new Date();
  const mois = periode && periode.mois !== undefined && periode.mois !== "" ? String(periode.mois) : String(now.getMonth());
  const annee = periode && periode.annee !== undefined && periode.annee !== "" ? String(periode.annee) : String(now.getFullYear());
  const [nom = "", prenom = ""] = (localStorage.getItem("heures_active_ouvrier") || "|").split("|");

  // Clé exacte de la page affichée (mémorisée par index.html), si elle correspond toujours à la période
  let key = localStorage.getItem("heures_active_key");
  const parts = key ? key.split("_") : [];
  if (!key || !key.startsWith("heures_v2_") || parts[2] !== mois || parts[3] !== annee) {
    key = getActiveStorageKey(mois, annee, nom, prenom);
  }
  return { key, mois, annee, nom: nom.trim(), prenom: prenom.trim() };
}

// Si la page se ferme pendant le délai, la dernière saisie part quand même au Pi.
function flushPendingCloudSave() {
  if (!_pendingSave) return;
  const { key, data } = _pendingSave;
  _pendingSave = null;
  if (_cloudSyncTimeout) { clearTimeout(_cloudSyncTimeout); _cloudSyncTimeout = null; }
  const parts = key.split("_");
  const now = new Date().toISOString();
  data._updated_at = now;
  try { localStorage.setItem(key, JSON.stringify(data)); } catch (e) {}
  const mois = parseInt(data.mois !== undefined ? data.mois : parts[2]);
  const annee = parseInt(data.annee !== undefined ? data.annee : parts[3]);
  try {
    fetch(`${location.origin}/sync/feuilles_heures`, {
      method: "POST", keepalive: true, credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, mois: isNaN(mois) ? null : mois, annee: isNaN(annee) ? null : annee,
        nom: (data.nom || "").trim(), prenom: (data.prenom || "").trim(), data, updated_at: now })
    });
  } catch (e) {}
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPendingCloudSave);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPendingCloudSave();
  });
}

let _fullSyncEnCours = null;

async function cloudFullSync(showToasts = false) {
  // Évite deux synchronisations simultanées (chargement + clic sur « Cloud »)
  if (_fullSyncEnCours) return _fullSyncEnCours;
  _fullSyncEnCours = _cloudFullSync(showToasts).finally(() => { _fullSyncEnCours = null; });
  return _fullSyncEnCours;
}

async function _cloudFullSync(showToasts = false) {
  const client = getSupabaseClient();
  if (!client) {
    if (showToasts) showToast("Synchronisation avec le Pi indisponible", "error");
    updateCloudStatusBadge("error", "Pi injoignable");
    return;
  }

  updateCloudStatusBadge("syncing", "Synchronisation cloud en cours...");
  let uploaded = 0;
  let downloaded = 0;
  let deleted = 0;
  const receivedKeys = [];

  try {
    // 1. Synchroniser la configuration
    const cloudCfg = await cloudFetchConfig();
    if (cloudCfg && Object.keys(cloudCfg).length > 0) {
      const localCfg = JSON.parse(localStorage.getItem("heures_config") || "{}");
      const merged = { ...DEFAULT_CONFIG, ...localCfg, ...cloudCfg };
      localStorage.setItem("heures_config", JSON.stringify(merged));
    } else {
      const localCfg = JSON.parse(localStorage.getItem("heures_config") || "{}");
      if (Object.keys(localCfg).length > 0) {
        await cloudSaveConfig(localCfg);
      }
    }

    // 1b. Renvoyer les suppressions faites pendant que le Pi était injoignable
    const suppressionsEnvoyees = await envoyerSuppressionsEnAttente(client);
    deleted += suppressionsEnvoyees;
    const encoreASupprimer = new Set(suppressionsToujoursValables().map(s => s.key));

    // 2. Récupérer toutes les feuilles distantes
    const { data: remoteRows, error } = await client.from("feuilles_heures").select("*").eq("inclure_supprimes", "1");
    if (error) throw error;

    const remoteMap = new Map();
    (remoteRows || []).forEach(row => {
      if (!row || !row.key) return;
      // Supprimée ici mais pas encore sur le Pi : ne pas la faire revenir
      if (encoreASupprimer.has(row.key)) return;
      remoteMap.set(row.key, row);
      // Ne jamais écraser la feuille en cours de saisie pas encore envoyée
      if (_pendingSave && _pendingSave.key === row.key) return;
      const localRaw = localStorage.getItem(row.key);
      const remoteTime = new Date(row.updated_at || 0).getTime();
      let localTime = -1;
      if (localRaw) {
        try { localTime = new Date(JSON.parse(localRaw)._updated_at || 0).getTime(); } catch (e) { localTime = 0; }
      }
      if (row._deleted) {
        // Supprimée sur un autre appareil : on l'efface ici aussi (sauf si modifiée depuis)
        if (localRaw && localTime <= remoteTime) {
          localStorage.removeItem(row.key);
          deleted++;
          receivedKeys.push(row.key);
        }
        return;
      }
      if (!row.data) return;
      if (remoteTime > localTime) {
        const recu = { ...row.data, _updated_at: row.updated_at };
        localStorage.setItem(row.key, JSON.stringify(recu));
        downloaded++;
        receivedKeys.push(row.key);
      }
    });

    // 3. Envoyer les feuilles locales manquantes ou plus récentes vers le cloud
    const localKeys = [];
    for (let i = 0; i < localStorage.length; i++) localKeys.push(localStorage.key(i));
    for (const k of localKeys) {
      if (k && k.startsWith("heures_v2_") && localStorage.getItem(k) !== null) {
        const remoteRow = remoteMap.get(k);
        try {
          const localData = JSON.parse(localStorage.getItem(k));
          if (!remoteRow) {
            await cloudSaveFeuille(k, localData);
            uploaded++;
          } else {
            const remoteTime = new Date(remoteRow.updated_at || 0).getTime();
            const localTime = new Date(localData._updated_at || 0).getTime();
            if (localTime > remoteTime) {
              await cloudSaveFeuille(k, localData);
              uploaded++;
            }
          }
        } catch (e) {}
      }
    }

    let totalCloud = 0;
    remoteMap.forEach(r => { if (!r._deleted) totalCloud++; });
    for (const k of localKeys) {
      if (k && k.startsWith("heures_v2_") && localStorage.getItem(k) !== null && (!remoteMap.get(k) || remoteMap.get(k)._deleted)) totalCloud++;
    }
    updateCloudStatusBadge("connected", `Synchronisé avec le Pi (${totalCloud} feuille${totalCloud > 1 ? 's' : ''})`);
    if (showToasts) {
      showToast(`Synchronisation terminée ! (+${uploaded} envoyée${uploaded > 1 ? 's' : ''}, +${downloaded} reçue${downloaded > 1 ? 's' : ''})`, "success");
    }
    window.dispatchEvent(new CustomEvent("heures-synced", { detail: { uploaded, downloaded, deleted, keys: receivedKeys } }));
  } catch (err) {
    console.error("Erreur synchronisation globale:", err);
    updateCloudStatusBadge("error", "Erreur de synchronisation avec le Pi");
    if (showToasts) {
      showToast("Échec de la synchronisation : " + (err.message || "Erreur réseau"), "error");
    }
  }
}

/**
 * Calcul précis des jours fériés légaux belges pour une année donnée
 */
function getBelgianHolidays(annee) {
  const holidays = {};

  holidays[`${annee}-01-01`] = "Nouvel An";
  holidays[`${annee}-05-01`] = "Fête du Travail";
  holidays[`${annee}-07-21`] = "Fête Nationale";
  holidays[`${annee}-08-15`] = "Assomption";
  holidays[`${annee}-11-01`] = "Toussaint";
  holidays[`${annee}-11-11`] = "Armistice";
  holidays[`${annee}-12-25`] = "Noël";

  const a = annee % 19;
  const b = Math.floor(annee / 100);
  const c = annee % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;

  const easterDate = new Date(annee, month - 1, day);

  const easterMonday = new Date(easterDate);
  easterMonday.setDate(easterDate.getDate() + 1);
  holidays[formatDateKey(easterMonday)] = "Lundi de Pâques";

  const ascension = new Date(easterDate);
  ascension.setDate(easterDate.getDate() + 39);
  holidays[formatDateKey(ascension)] = "Ascension";

  const pentecoteMonday = new Date(easterDate);
  pentecoteMonday.setDate(easterDate.getDate() + 50);
  holidays[formatDateKey(pentecoteMonday)] = "Lundi de Pentecôte";

  return holidays;
}

function formatDateKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function isBelgianHoliday(jour, moisIdx, annee) {
  const m = String(moisIdx + 1).padStart(2, "0");
  const j = String(jour).padStart(2, "0");
  const key = `${annee}-${m}-${j}`;
  const holidays = getBelgianHolidays(annee);
  return holidays[key] || null;
}

/**
 * Gestion du Thème Clair / Sombre
 */
function initTheme() {
  try {
    const savedTheme = localStorage.getItem("app_theme");
    if (savedTheme) {
      document.documentElement.setAttribute("data-theme", savedTheme);
    } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      document.documentElement.setAttribute("data-theme", "dark");
    }
  } catch (e) {}
}

function toggleTheme() {
  try {
    const cur = document.documentElement.getAttribute("data-theme");
    const next = (cur === "dark") ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("app_theme", next);

    const btn = document.getElementById("themeToggleBtn");
    if (btn) {
      btn.innerHTML = (next === "dark") ? "☀️" : "🌙";
      btn.title = (next === "dark") ? "Passer en mode clair" : "Passer en mode sombre";
    }
  } catch (e) {}
}

initTheme();

/**
 * Charge la configuration depuis le Pi (MadPI), avec fallback localStorage et config.json
 */
async function loadConfig() {
  let config = { ...DEFAULT_CONFIG };

  // 1. Lecture du cache local pour affichage instantané
  try {
    const stored = localStorage.getItem("heures_config");
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed.tarif_km && !parsed.tarif_km_chauffeur) {
        parsed.tarif_km_chauffeur = parsed.tarif_km;
      }
      config = { ...DEFAULT_CONFIG, ...parsed };
    }
  } catch (e) {
    console.warn("Erreur lecture cache local config:", e);
  }

  // 2. Récupération directe depuis la base de données Supabase
  try {
    const cloudCfg = await cloudFetchConfig();
    if (cloudCfg && Object.keys(cloudCfg).length > 0) {
      config = { ...config, ...cloudCfg };
      localStorage.setItem("heures_config", JSON.stringify(config));
      if (config.gemini_api_key) {
        localStorage.setItem("gemini_api_key", config.gemini_api_key);
      }
    } else if (!localStorage.getItem("heures_config")) {
      // Si la base est encore vide, on tente de charger le config.json initial
      const res = await fetch("config.json");
      if (res.ok) {
        const json = await res.json();
        config = { ...DEFAULT_CONFIG, ...json };
        localStorage.setItem("heures_config", JSON.stringify(config));
        // Enregistrer la configuration initiale dans la base Supabase
        await cloudSaveConfig(config);
      }
    }
  } catch (err) {
    console.warn("Connexion cloud indisponible, utilisation du cache local pour la config.", err);
  }

  return config;
}

async function saveConfig(config) {
  localStorage.setItem("heures_config", JSON.stringify(config));
  if (config.gemini_api_key) {
    localStorage.setItem("gemini_api_key", config.gemini_api_key);
  }
  // Enregistrement immédiat dans la base Supabase
  const ok = await cloudSaveConfig(config);
  return ok;
}

/**
 * Utilitaires temps
 */
function parseHHMM(str) {
  if (!str) return 0;
  const m = String(str).trim().match(/^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/);
  if (!m) return 0;
  return +m[1] * 3600 + +m[2] * 60 + (m[3] ? +m[3] : 0);
}

function toHHMM(sec) {
  const neg = sec < 0;
  let s = Math.abs(Math.round(sec));
  const h = Math.floor(s / 3600);
  const mn = Math.floor((s % 3600) / 60);
  return (neg ? "-" : "") + String(h).padStart(2, "0") + ":" + String(mn).padStart(2, "0");
}

function parseHM(str) {
  if (!str) return 0;
  const [h, m] = String(str).split(":").map(Number);
  return (h || 0) + (m || 0) / 60;
}

function formatHM(hours) {
  return toHHMM((hours || 0) * 3600);
}

function slugifyWorker(nom, prenom) {
  const sanitize = (str) => String(str || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

  const n = sanitize(nom);
  const p = sanitize(prenom);
  return [n, p].filter(Boolean).join("_");
}

function getStorageKey(mois, annee, nom = "", prenom = "") {
  const slug = slugifyWorker(nom, prenom);
  if (slug) {
    return `heures_v2_${mois}_${annee}_${slug}`;
  }
  return `heures_v2_${mois}_${annee}`;
}

function getActiveStorageKey(mois, annee, nom = "", prenom = "") {
  const specificKey = getStorageKey(mois, annee, nom, prenom);
  if (localStorage.getItem(specificKey)) return specificKey;

  // Fallback rétrocompatible : chercher la clé sans suffixe
  const legacyKey = `heures_v2_${mois}_${annee}`;
  const legRaw = localStorage.getItem(legacyKey);
  if (legRaw) {
    try {
      const parsed = JSON.parse(legRaw);
      const parsedSlug = slugifyWorker(parsed.nom, parsed.prenom);
      const curSlug = slugifyWorker(nom, prenom);
      if (!parsedSlug || !curSlug || parsedSlug === curSlug) {
        return legacyKey;
      }
    } catch (e) {}
  }

  return specificKey;
}

function isChauffeur(chauffeurVal, nom, prenom) {
  const c = (chauffeurVal || "").trim().toLowerCase();
  if (!c) return true;
  const n = (nom || "").trim().toLowerCase();
  const p = (prenom || "").trim().toLowerCase();

  if (n && c.includes(n)) return true;
  if (p && c.includes(p)) return true;
  if (n && n.includes(c)) return true;
  if (p && p.includes(c)) return true;

  return false;
}

function escapeHTML(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function showToast(message, type = "info", duration = 3000) {
  let container = document.getElementById("toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "toast-container";
    document.body.appendChild(container);
  }

  const toast = document.createElement("div");
  toast.className = `toast ${type}`;

  let icon = "ℹ️";
  if (type === "success") icon = "✅";
  if (type === "error") icon = "❌";
  if (type === "warning") icon = "⚠️";

  toast.innerHTML = `<span>${icon}</span><span>${escapeHTML(message)}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(10px) scale(0.9)";
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

/**
 * Initialise la barre de navigation universelle avec mode sombre et indicateur Cloud
 */
function initNavBar(activePage = "") {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const navHtml = `
    <nav class="app-nav no-print">
      <div class="app-nav-inner">
        <a href="index.html" class="app-brand">
          <div class="app-brand-icon">⏱️</div>
          <span>Heures Mensuelles</span>
        </a>
        <div class="app-nav-right">
          <ul class="app-nav-links">
            <li><a href="index.html" class="nav-link ${activePage === 'index' ? 'active' : ''}">📅 Saisie</a></li>
            <li><a href="historique.html" class="nav-link ${activePage === 'historique' ? 'active' : ''}">📋 Historique</a></li>
            <li><a href="resume.html" class="nav-link ${activePage === 'resume' ? 'active' : ''}">📊 Résumé</a></li>
            <li><a href="import_photo.html" class="nav-link ${activePage === 'import_photo' ? 'active' : ''}">📷 Import Photo / PDF</a></li>
            <li><a href="config.html" class="nav-link ${activePage === 'config' ? 'active' : ''}">⚙️ Paramètres</a></li>
          </ul>
          <button type="button" class="cloud-sync-btn" id="navCloudSyncBtn" onclick="cloudFullSync(true)" title="Synchroniser avec le Pi">
            <span class="cloud-status-dot connected" id="navCloudStatusDot"></span>
            <span id="navCloudIcon" class="cloud-sync-icon">☁️</span>
            <span>Cloud</span>
          </button>
          <button type="button" class="theme-toggle-btn" id="themeToggleBtn" onclick="toggleTheme()" title="${isDark ? 'Passer en mode clair' : 'Passer en mode sombre'}">
            ${isDark ? '☀️' : '🌙'}
          </button>
        </div>
      </div>
    </nav>
  `;
  document.body.insertAdjacentHTML("afterbegin", navHtml);

  // Synchronisation automatique silencieuse
  setTimeout(() => {
    cloudFullSync(false);
  }, 400);
}

/**
 * Sauvegarde et Restauration Globale
 */
function exportGlobalBackup() {
  const backup = {
    version: "2.0",
    exportDate: new Date().toISOString(),
    config: JSON.parse(localStorage.getItem("heures_config") || "{}"),
    feuilles: {}
  };

  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith("heures_v2_")) {
      try {
        backup.feuilles[k] = JSON.parse(localStorage.getItem(k));
      } catch (e) {}
    }
  }

  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const filename = `sauvegarde_globale_heures_${new Date().toISOString().slice(0, 10)}.json`;
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast("Sauvegarde globale exportée !", "success");
}

async function importGlobalBackup(jsonData) {
  if (!jsonData || !jsonData.feuilles) {
    throw new Error("Format de sauvegarde globale invalide.");
  }

  if (jsonData.config && Object.keys(jsonData.config).length > 0) {
    localStorage.setItem("heures_config", JSON.stringify(jsonData.config));
    await cloudSaveConfig(jsonData.config);
  }

  let count = 0;
  for (const [key, val] of Object.entries(jsonData.feuilles)) {
    if (key.startsWith("heures_v2_")) {
      localStorage.setItem(key, JSON.stringify(val));
      await cloudSaveFeuille(key, val);
      count++;
    }
  }

  return count;
}
