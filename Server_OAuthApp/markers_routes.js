import express from "express";
import * as Markers from "./markers_repo.js";

const router = express.Router();

const EDIT_ROLES = new Set(["editor", "moderator", "admin"]);
const DELETE_ROLES = new Set(["moderator", "admin"]);
const MAX_MARKERS_BATCH = 500;
const MAX_COLLECTED_BATCH = 1000;

function hasSessionUser(req) {
  return Boolean(req.session?.user_id);
}

function requireRole(req, res, allowedRoles) {
  if (!hasSessionUser(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return false;
  }
  if (!allowedRoles.has(req.session.role)) {
    res.status(403).json({ error: "Forbidden" });
    return false;
  }
  return true;
}

function isNonEmptyString(value, maxLen = 128) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maxLen;
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function validateMarker(marker) {
  if (!marker || typeof marker !== "object" || Array.isArray(marker)) return {ok: false, error: "Not object", id: marker?.id};
  if (!isNonEmptyString(marker.id, 128)) return {ok: false, error: "Id Error", id: marker?.id};
  if (!isNonEmptyString(marker.name, 128)) return {ok: false, error: "Name Error", id: marker?.id};
  if (!isNonEmptyString(marker.description, 128)) return {ok: false, error: "Description Error", id: marker?.id};
  if (!isNonEmptyString(marker.icon_id, 128)) return {ok: false, error: "Icon ID Error", id: marker?.id};
  if (!isNonEmptyString(marker.reg_id, 128)) return {ok: false, error: "Region Error", id: marker?.id};
  if (!isFiniteNumber(marker.lat) || marker.lat < 0 || marker.lat > 256) return {ok: false, error: "Lat Error", id: marker?.id};
  if (!isFiniteNumber(marker.lng) || marker.lng < 0 || marker.lng > 256) return {ok: false, error: "Lng Error", id: marker?.id};

  if (marker.under_ground != null && typeof marker.under_ground !== "boolean") return {ok: false, error: "Undeground Error", id: marker?.id};
  if (marker.height != null && (!isFiniteNumber(marker.height) || marker.height < -10000 || marker.height > 10000)) return {ok: false, error: "Height Error", id: marker?.id};

  for (const channel of ["color_r", "color_g", "color_b"]) {
    if (marker[channel] != null) {
      if (!Number.isInteger(marker[channel]) || marker[channel] < 0 || marker[channel] > 255) return {ok: false, error: "Color", id: marker?.id};
    }
  }

  return {ok: true};
}

function parseTokenArray(rawTokens) {
  if (rawTokens == undefined) {
    return { ok: true, value: null };
  }
  const tokens = Array.isArray(rawTokens) ? rawTokens : [rawTokens];
  if (
    tokens.some(
      (t) =>
        typeof t !== "string" ||
        t.length < 2 ||
        !["+", "-"].includes(t[0])
    )
  ) {
    return { ok: false, value: null };
  }
  return { ok: true, value: tokens };
}

//  !!! Конец инструментального блока

// GET /api/markers/all
// Получение всех маркеров.
router.get("/all", async (req, res, next) => {
  try {
    const userId = req.session.user_id ?? null;
    const rows = await Markers.getAllMarkers(userId);
    res.json(rows);
  } catch (err) {
    console.error("GET /api/markers/all failed:", err);
    next(err);
  }
});

// GET /api/markers/collected
// Получение всех собранных пользователем маркеров.
router.get("/collected", async (req, res, next) => {
  try {
    const userId = req.session.user_id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    const rows = await Markers.getAllCollectedMarkers(userId);
    res.json(rows);
  } catch (err) {
    console.error("GET /api/markers/collected failed:", err);
    next(err);
  }
});

// GET /api/markers/filter
// Получение маркеров по фильтрам.
router.get("/filter", async (req, res, next) => {
  try {
    const { userIdToken } = req.query;
    if (userIdToken != undefined) {
      if (typeof userIdToken !== "string" || !/^[+-][0-9]+$/.test(userIdToken)) {
        return res.status(400).json({ error: "userIdToken must match +<id> or -<id>" });
      }
    }

    const rawUnderGround = req.query.underGround;
    let underGround = null;
    if (rawUnderGround === undefined) underGround = null;
    else if (rawUnderGround === "true") underGround = true;
    else if (rawUnderGround === "false") underGround = false;
    else return res.status(400).json({ error: "underGround must be true or false" });

    const parsedRegion = parseTokenArray(req.query.regionTokens);
    if (!parsedRegion.ok) {
      return res.status(400).json({ error: "regionTokens must contain tokens like +<reg_id> or -<reg_id>" });
    }
    const regionTokens = parsedRegion.value;


    const parsedIcon = parseTokenArray(req.query.iconTokens);
    if (!parsedIcon.ok) {
      return res.status(400).json({ error: "iconTokens must contain tokens like +<icon_id> or -<icon_id>" });
    }
    const iconTokens = parsedIcon.value;

    const parsed_content_types = parseTokenArray(req.query.contentTypeTokens);
    if (!parsed_content_types.ok) {
      return res.status(400).json({ error: "contentTypeTokens must contain tokens like +<content_type> or -<content_type>" });
    }
    const contentTypeTokens = parsed_content_types.value;

    const parsed_content_ids = parseTokenArray(req.query.contentIdTokens);
    if (!parsed_content_ids.ok) {
      return res.status(400).json({ error: "contentIdTokens must contain tokens like +<content_id> or -<content_id>" });
    }
    const contentIdTokens = parsed_content_ids.value;


    if ([userIdToken, regionTokens, iconTokens, contentTypeTokens, contentIdTokens, underGround].every(v => v == null)) {
      return res.status(400).json({ error: "At least one filter parameter is required" });
    }

    const rows = await Markers.getMarkersByFilter(userIdToken, regionTokens, iconTokens, contentTypeTokens, contentIdTokens, underGround);
    
    res.json(rows);
  } catch (err) {
    console.error("GET /api/markers/filter failed:", err);
    next(err);
  }
});

// POST /api/markers/single
// Апсерт одного измененного или добавленного маркера.
router.post("/single", async (req, res, next) => {
  try {
    if (!requireRole(req, res, EDIT_ROLES)) {
      return res.status(403).json({ error: "Forbidden" });
    };;

    const marker = req.body;
    const valid = validateMarker(marker)
    if (!valid.ok) {
      return res.status(400).json({ error: valid.error, id: valid.id });
    }

    console.log("User Id:", req.session?.user_id);
    console.log("User Role:", req.session?.role);
    const row = await Markers.upsertMarker(marker);
    res.json(row);
  } catch (err) {
    console.error("POST /api/markers/single failed:", err);
    next(err);
  }
});


// POST /api/markers/array
// Апсерт массива измененных или добавленных маркеров. Батч.
router.post("/array", async (req, res, next) => {
  try {
    if (!requireRole(req, res, EDIT_ROLES)) {
      return res.status(403).json({ error: "Forbidden" });
    };

    const markers = req.body;
    if (!Array.isArray(markers)) {
      return res.status(400).json({ error: "JSON array is required" });
    }
    if (markers.length === 0) {
      return res.status(400).json({ error: "markers array must not be empty" });
    }
    if (markers.length > MAX_MARKERS_BATCH) {
      return res.status(400).json({ error: `markers array too large (max ${MAX_MARKERS_BATCH})` });
    }
    
    const errors = [];

    for (let i = 0; i < markers.length; i++) {
      const result = validateMarker(markers[i]);

      if (!result.ok) {
        errors.push({
          index: i,
          ...result
        });
      }
    }

    if (errors.length) {
      return res.status(400).json({
        error: "Invalid marker payload in array",
        errors
      });
    }
    console.log("User Id:", req.session?.user_id);
    console.log("User Role:", req.session?.role);
    const result = await Markers.upsertMarkersBatch(markers);
    res.json(result);
  } catch (err) {
    console.error("POST /api/markers/array failed:", err);
    next(err);
  }
});

// POST /api/markers/collected/single
// Помечает один маркер как собранный этим пользователем.
router.post("/collected/single", async (req, res, next) => {
  try {
    const userId = req.session.user_id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { markerId } = req.body;
    if (!isNonEmptyString(markerId, 128)) {
      return res.status(400).json({ error: "markerId is required" });
    }

    const row = await Markers.setCollectedMarker(markerId, userId);
    res.json(row);
  } catch (err) {
    console.error("POST /api/markers/collected/single failed:", err);
    next(err);
  }
});

// POST /api/markers/collected/array
// Помечает массив маркеров как собранные этим пользователем. Батч.
router.post("/collected/array", async (req, res, next) => {
  try {
    const userId = req.session.user_id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { markerIds } = req.body;
    if (!Array.isArray(markerIds)) {
      return res.status(400).json({ error: "markerIds must be an array" });
    }
    if (markerIds.length === 0) {
      return res.status(400).json({ error: "markerIds must not be empty" });
    }
    if (markerIds.length > MAX_COLLECTED_BATCH) {
      return res.status(400).json({ error: `markerIds array too large (max ${MAX_COLLECTED_BATCH})` });
    }
    if (markerIds.some((id) => !isNonEmptyString(id, 128))) {
      return res.status(400).json({ error: "markerIds must contain non-empty strings" });
    }

    const rows = await Markers.addCollectedMarkersBatch(markerIds, userId);
    res.json(rows);
  } catch (err) {
    console.error("POST /api/markers/collected/array failed:", err);
    next(err);
  }
});

// DELETE /api/markers/single
// Удаляет один маркер.
router.delete("/single", async (req, res, next) => {
  try {
    if (!requireRole(req, res, DELETE_ROLES)) {
      return res.status(403).json({ error: "Forbidden" });
    };;

    const { markerId } = req.body;
    if (!isNonEmptyString(markerId, 128)) {
      return res.status(400).json({ error: "markerId is required" });
    }

    console.log("User Id:", req.session?.user_id);
    console.log("User Role:", req.session?.role);
    const deleted = await Markers.deleteMarker(markerId);
    if (!deleted) return res.status(404).json({ error: "not found" });
    res.json(deleted);
  } catch (err) {
    console.error("DELETE /api/markers/single failed:", err);
    next(err);
  }
});

// DELETE /api/markers/array
// Удаляет массив маркеров. Батч.
router.delete("/array", async (req, res, next) => {
  try {
    if (!requireRole(req, res, DELETE_ROLES)) {
      return res.status(403).json({ error: "Forbidden" });
    };;

    const { markerIds } = req.body;
    if (!Array.isArray(markerIds)) {
      return res.status(400).json({ error: "markerIds must be an array" });
    }
    if (markerIds.length === 0) {
      return res.status(400).json({ error: "markerIds must not be empty" });
    }
    if (markerIds.length > MAX_MARKERS_BATCH) {
      return res.status(400).json({ error: `markerIds array too large (max ${MAX_MARKERS_BATCH})` });
    }
    if (markerIds.some((id) => !isNonEmptyString(id, 128))) {
      return res.status(400).json({ error: "markerIds must contain non-empty strings" });
    }

    console.log("User Id:", req.session?.user_id);
    console.log("User Role:", req.session?.role);
    const deleted = await Markers.deleteMarkersBatch(markerIds);
    res.json(deleted);
  } catch (err) {
    console.error("DELETE /api/markers/array failed:", err);
    next(err);
  }
});

export default router;
