/**
 * ACL CSV Compare Engine — Production Optimized
 * Handles 1M+ rows efficiently using Map-based O(1) lookups.
 *
 * Algorithm:
 * 1. Fingerprint-based exact matching (UNCHANGED) using count maps — O(n)
 * 2. Composite key classification for unmatched rows — O(n)
 *
 * Rule: role/group is part of the key → if it changes, row is REMOVED + ADDED (not CHANGED)
 */

"use strict";

// ─── CSV Parsing (Optimized) ────────────────────────────────────────────────────

/**
 * Split a CSV line respecting quoted fields.
 * Handles: escaped quotes (""), commas inside quotes, empty fields.
 */
function splitCSVLine(line) {
    const result = [];
    const len = line.length;
    let current = "";
    let inQuotes = false;
    let i = 0;

    while (i < len) {
        const ch = line.charCodeAt(i);

        if (ch === 34) { // '"'
            if (inQuotes && i + 1 < len && line.charCodeAt(i + 1) === 34) {
                current += '"';
                i += 2;
            } else {
                inQuotes = !inQuotes;
                i++;
            }
        } else if (ch === 44 && !inQuotes) { // ','
            result.push(current);
            current = "";
            i++;
        } else {
            current += line[i];
            i++;
        }
    }
    result.push(current);
    return result;
}

/**
 * Parse CSV text into array of frozen row objects.
 * Headers are normalized (trimmed, lowercase).
 * Values are trimmed. Rows are frozen for immutability.
 */
function parseCSV(text) {
    // Normalize line endings in one pass
    const lines = text.replace(/\r\n|\r/g, "\n").split("\n");

    if (lines.length === 0) return { headers: [], rows: [] };

    // Parse headers
    const headers = splitCSVLine(lines[0]).map(h => h.trim().toLowerCase());
    const colCount = headers.length;

    // Pre-allocate estimated capacity
    const rows = [];
    rows.length = lines.length - 1; // pre-size hint
    let rowIdx = 0;

    for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        // Skip empty lines (fast check)
        if (line.length === 0 || (line.length === 1 && line.charCodeAt(0) <= 32)) continue;

        const values = splitCSVLine(line);
        const obj = Object.create(null); // no prototype overhead

        for (let c = 0; c < colCount; c++) {
            obj[headers[c]] = (values[c] || "").trim();
        }

        rows[rowIdx++] = Object.freeze(obj);
    }

    // Trim to actual size
    rows.length = rowIdx;

    return { headers, rows };
}

// ─── Key & Fingerprint Generation ───────────────────────────────────────────────

/**
 * Generate composite key (normalized lowercase, joined with ||).
 * Uses pre-built column index array for speed.
 */
function makeKey(row, keyCols) {
    let key = "";
    for (let i = 0; i < keyCols.length; i++) {
        if (i > 0) key += "||";
        key += (row[keyCols[i]] || "").toLowerCase();
    }
    return key;
}

/**
 * Generate full-row fingerprint for exact matching.
 * All columns normalized to lowercase.
 */
function makeFingerprint(row, allCols) {
    let fp = "";
    for (let i = 0; i < allCols.length; i++) {
        if (i > 0) fp += "||";
        fp += (row[allCols[i]] || "").toLowerCase();
    }
    return fp;
}

// ─── Comparison Logic (Optimized for 1M+ rows) ─────────────────────────────────

/**
 * Main comparison function.
 *
 * @param {Array} rowsA - Parsed rows from old CSV (frozen objects)
 * @param {Array} rowsB - Parsed rows from new CSV (frozen objects)
 * @param {Array} keyCols - Columns forming the composite key
 * @param {Array} allCols - All column names
 * @returns {Object} { added, removed, changed, unchanged, counts }
 */
function compareData(rowsA, rowsB, keyCols, allCols) {
    const added = [];
    const removed = [];
    const changed = [];
    let unchangedCount = 0;

    // ─── Step 1: Fingerprint counting for exact matches ──────────────────────
    // Instead of storing all unchanged rows (memory heavy for 500K+),
    // we count them and only store unmatched rows for Step 2.

    // Build fingerprint count map for A
    const fpMapA = new Map(); // fp → { count, indices[] }
    for (let i = 0; i < rowsA.length; i++) {
        const fp = makeFingerprint(rowsA[i], allCols);
        const entry = fpMapA.get(fp);
        if (entry) {
            entry.count++;
            entry.indices.push(i);
        } else {
            fpMapA.set(fp, { count: 1, indices: [i] });
        }
    }

    // Build fingerprint count map for B
    const fpMapB = new Map();
    for (let i = 0; i < rowsB.length; i++) {
        const fp = makeFingerprint(rowsB[i], allCols);
        const entry = fpMapB.get(fp);
        if (entry) {
            entry.count++;
            entry.indices.push(i);
        } else {
            fpMapB.set(fp, { count: 1, indices: [i] });
        }
    }

    // Determine matched (UNCHANGED) indices using min(countA, countB)
    const matchedA = new Uint8Array(rowsA.length); // 0 = unmatched, 1 = matched
    const matchedB = new Uint8Array(rowsB.length);

    for (const [fp, entryA] of fpMapA) {
        const entryB = fpMapB.get(fp);
        if (!entryB) continue;

        const matchCount = Math.min(entryA.count, entryB.count);
        unchangedCount += matchCount;

        for (let m = 0; m < matchCount; m++) {
            matchedA[entryA.indices[m]] = 1;
            matchedB[entryB.indices[m]] = 1;
        }
    }

    // Free fingerprint maps (allow GC)
    fpMapA.clear();
    fpMapB.clear();

    // ─── Step 2: Classify unmatched rows by composite key ────────────────────

    // Build key multi-map for unmatched A rows
    const keyMapA = new Map();
    for (let i = 0; i < rowsA.length; i++) {
        if (matchedA[i]) continue;
        const key = makeKey(rowsA[i], keyCols);
        const arr = keyMapA.get(key);
        if (arr) {
            arr.push(rowsA[i]);
        } else {
            keyMapA.set(key, [rowsA[i]]);
        }
    }

    // Build key multi-map for unmatched B rows
    const keyMapB = new Map();
    for (let i = 0; i < rowsB.length; i++) {
        if (matchedB[i]) continue;
        const key = makeKey(rowsB[i], keyCols);
        const arr = keyMapB.get(key);
        if (arr) {
            arr.push(rowsB[i]);
        } else {
            keyMapB.set(key, [rowsB[i]]);
        }
    }

    // Pre-compute key column set for diff detection
    const keyColSet = new Set(keyCols);

    // Process keys present in A
    for (const [key, aRows] of keyMapA) {
        if (!keyMapB.has(key)) {
            // Key only in old → all REMOVED
            for (let i = 0; i < aRows.length; i++) {
                removed.push(aRows[i]);
            }
        } else {
            // Key in both → pair rows for CHANGED detection
            const bRows = keyMapB.get(key);
            const usedB = new Uint8Array(bRows.length);

            for (let i = 0; i < aRows.length; i++) {
                let paired = false;

                for (let j = 0; j < bRows.length; j++) {
                    if (usedB[j]) continue;

                    // Compute diff
                    const diffs = [];
                    for (let c = 0; c < allCols.length; c++) {
                        const col = allCols[c];
                        if (keyColSet.has(col)) continue;
                        const valA = (aRows[i][col] || "").toLowerCase();
                        const valB = (bRows[j][col] || "").toLowerCase();
                        if (valA !== valB) {
                            diffs.push(col + ": " + (aRows[i][col] || "") + " \u2192 " + (bRows[j][col] || ""));
                        }
                    }

                    if (diffs.length > 0) {
                        changed.push({ row: bRows[j], note: diffs.join(" | ") });
                        usedB[j] = 1;
                        paired = true;
                        break;
                    }
                }

                if (!paired) {
                    removed.push(aRows[i]);
                }
            }

            // Remaining unmatched B rows → ADDED
            for (let j = 0; j < bRows.length; j++) {
                if (!usedB[j]) {
                    added.push(bRows[j]);
                }
            }

            // Remove from B map (processed)
            keyMapB.delete(key);
        }
    }

    // Keys only in B → ADDED
    for (const [, bRows] of keyMapB) {
        for (let i = 0; i < bRows.length; i++) {
            added.push(bRows[i]);
        }
    }

    return Object.freeze({
        added,
        removed,
        changed,
        unchangedCount,
        counts: Object.freeze({
            added: added.length,
            removed: removed.length,
            changed: changed.length,
            unchanged: unchangedCount
        })
    });
}

module.exports = { parseCSV, compareData, makeKey, splitCSVLine };
