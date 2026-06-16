/**
 * ACL CSV Compare Runner — Production Ready
 * 
 * Handles 1M+ rows with optimized memory and execution flow.
 * Full automation: Compare → CSV Output → ZIP → Email (if changes detected).
 *
 * Usage: node compare.js
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { parseCSV, compareData } = require("./compare-engine");

// ─── Configuration ──────────────────────────────────────────────────────────────

const DOWNLOADS_DIR = "C:\\Users\\Z0326731\\Downloads";
const FILE_PATTERN = /^ResultsTable~plmmaster~.*\.csv$/i;

const OUTPUT_DIR = path.join(__dirname, "output");
const ZIP_PATH = path.join(__dirname, "acl_report.zip");
const PS_SCRIPT_PATH = path.join(__dirname, "send_email.ps1");

/**
 * Composite key: Container name + Organization name + Role/group
 * Role/group in key ensures role changes → REMOVED + ADDED (not CHANGED)
 */
const KEY_COLUMNS = Object.freeze([
    "container name",
    "organization name",
    "role/group"
]);

// ─── File Detection ─────────────────────────────────────────────────────────────

/**
 * Scans the Downloads folder for files matching ResultsTable~plmmaster~*.csv,
 * sorts by last modified time (latest first), and returns the two most recent.
 */
function detectInputFiles() {
    if (!fs.existsSync(DOWNLOADS_DIR)) {
        console.error("\u274C Downloads folder not found:", DOWNLOADS_DIR);
        process.exit(1);
    }

    const allFiles = fs.readdirSync(DOWNLOADS_DIR);
    const matched = allFiles
        .filter(f => FILE_PATTERN.test(f))
        .map(f => {
            const fullPath = path.join(DOWNLOADS_DIR, f);
            const stat = fs.statSync(fullPath);
            return { name: f, path: fullPath, mtime: stat.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime); // latest first

    if (matched.length < 2) {
        console.error("\u274C Not enough CSV files to compare");
        console.error("   Found " + matched.length + " file(s) matching pattern: ResultsTable~plmmaster~*.csv");
        console.error("   Need at least 2 files in: " + DOWNLOADS_DIR);
        process.exit(1);
    }

    const INPUT_NEW = matched[0].path;
    const INPUT_OLD = matched[1].path;

    return { INPUT_OLD, INPUT_NEW };
}

// ─── Main Execution ─────────────────────────────────────────────────────────────

function main() {
    const startTime = Date.now();

    console.log("═══════════════════════════════════════════════");
    console.log("  ACL CSV Comparison Tool — Production");
    console.log("═══════════════════════════════════════════════");
    console.log("");

    // ─── Step 1: Auto-detect files from Downloads ────────────────────────────
    const { INPUT_OLD, INPUT_NEW } = detectInputFiles();

    console.log("Using files:");
    console.log("   OLD: " + INPUT_OLD);
    console.log("   NEW: " + INPUT_NEW);
    console.log("");

    const textOld = fs.readFileSync(INPUT_OLD, "utf-8");
    const textNew = fs.readFileSync(INPUT_NEW, "utf-8");
    console.log("\u2705 Files loaded");

    // ─── Step 2: Parse CSV ───────────────────────────────────────────────────
    const parsedOld = parseCSV(textOld);
    const parsedNew = parseCSV(textNew);

    const rowsOld = parsedOld.rows;
    const rowsNew = parsedNew.rows;

    // Merge all column names from both files
    const allColsSet = new Set([...parsedOld.headers, ...parsedNew.headers]);
    const allCols = Array.from(allColsSet);

    console.log("\u2705 Parsing done");
    console.log("   Old file: " + rowsOld.length.toLocaleString() + " rows");
    console.log("   New file: " + rowsNew.length.toLocaleString() + " rows");
    console.log("   Key: " + KEY_COLUMNS.join(" + "));
    console.log("");

    // ─── Step 3: Compare ─────────────────────────────────────────────────────
    const results = compareData(rowsOld, rowsNew, KEY_COLUMNS, allCols);
    const counts = results.counts;

    console.log("\u2705 Comparison completed");
    console.log("   ADDED:     " + counts.added);
    console.log("   REMOVED:   " + counts.removed);
    console.log("   CHANGED:   " + counts.changed);
    console.log("   UNCHANGED: " + counts.unchanged.toLocaleString());
    console.log("");

    // ─── Step 4: Write CSV Outputs ───────────────────────────────────────────
    if (!fs.existsSync(OUTPUT_DIR)) {
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    }

    writeCSV(path.join(OUTPUT_DIR, "added.csv"), results.added, allCols, false);
    writeCSV(path.join(OUTPUT_DIR, "removed.csv"), results.removed, allCols, false);
    writeCSV(path.join(OUTPUT_DIR, "changed.csv"), results.changed, allCols, true);
    writeUnchangedCount(path.join(OUTPUT_DIR, "unchanged.csv"), counts.unchanged);

    console.log("\u2705 CSVs created");

    // ─── Step 5: Write Summary Report ────────────────────────────────────────
    writeSummary(counts, INPUT_OLD, INPUT_NEW);
    console.log("\u2705 Summary report created");

    // ─── Step 6: Fail-safe — Skip email if no changes ────────────────────────
    if (counts.added === 0 && counts.removed === 0 && counts.changed === 0) {
        console.log("");
        console.log("\u26A0\uFE0F  No changes detected \u2014 email skipped");
        console.log("");
        logDuration(startTime);
        return;
    }

    // ─── Step 7: Create ZIP ──────────────────────────────────────────────────
    createZip();
    console.log("\u2705 ZIP created");

    // ─── Step 8: Send Email ──────────────────────────────────────────────────
    sendEmail(counts);
    console.log("\u2705 Email sent to biswa.acharya@zf.com");

    console.log("");
    logDuration(startTime);
}

// ─── CSV Output (Streaming for large data) ──────────────────────────────────────

/**
 * Write rows to CSV. For changed rows, includes a "note" column.
 * Uses streaming write for memory efficiency with large datasets.
 */
function writeCSV(filepath, rows, allCols, includeNote) {
    if (rows.length === 0) {
        fs.writeFileSync(filepath, "No records in this category.\n", "utf-8");
        return;
    }

    const headers = includeNote ? [...allCols, "note"] : [...allCols];
    const fd = fs.openSync(filepath, "w");

    // Write header
    fs.writeSync(fd, headers.map(escapeField).join(",") + "\n");

    // Write rows
    for (let i = 0; i < rows.length; i++) {
        const item = rows[i];
        // changed rows have { row, note }, others are plain row objects
        const row = includeNote ? item.row : item;
        let line = "";

        for (let c = 0; c < allCols.length; c++) {
            if (c > 0) line += ",";
            line += escapeField(row[allCols[c]] || "");
        }

        if (includeNote) {
            line += "," + escapeField(item.note || "");
        }

        fs.writeSync(fd, line + "\n");
    }

    fs.closeSync(fd);
}

/**
 * For unchanged rows, we don't store 500K+ rows in memory.
 * Just write the count to a file.
 */
function writeUnchangedCount(filepath, count) {
    fs.writeFileSync(filepath, "Unchanged rows: " + count.toLocaleString() + "\n", "utf-8");
}

/**
 * Escape a CSV field (quote if contains comma, quote, or newline).
 */
function escapeField(value) {
    if (value.indexOf(",") !== -1 || value.indexOf('"') !== -1 || value.indexOf("\n") !== -1) {
        return '"' + value.replace(/"/g, '""') + '"';
    }
    return value;
}

// ─── Summary Report ─────────────────────────────────────────────────────────────

function writeSummary(counts, inputOld, inputNew) {
    const report = {
        timestamp: new Date().toISOString(),
        inputOld: inputOld,
        inputNew: inputNew,
        keyColumns: KEY_COLUMNS,
        summary: {
            added: counts.added,
            removed: counts.removed,
            changed: counts.changed,
            unchanged: counts.unchanged,
            total: counts.added + counts.removed + counts.changed + counts.unchanged
        }
    };

    fs.writeFileSync(
        path.join(OUTPUT_DIR, "report.json"),
        JSON.stringify(report, null, 2),
        "utf-8"
    );

    const summaryCSV = [
        "Category,Count",
        "ADDED," + counts.added,
        "REMOVED," + counts.removed,
        "CHANGED," + counts.changed,
        "UNCHANGED," + counts.unchanged,
        "TOTAL," + report.summary.total
    ].join("\n") + "\n";

    fs.writeFileSync(path.join(OUTPUT_DIR, "report.csv"), summaryCSV, "utf-8");
}

// ─── ZIP Creation (Synchronous — ensures completion before email) ────────────────

function createZip() {
    // Remove old ZIP if exists
    if (fs.existsSync(ZIP_PATH)) {
        fs.unlinkSync(ZIP_PATH);
    }

    // Verify output CSVs exist
    const csvFiles = fs.readdirSync(OUTPUT_DIR).filter(f => f.endsWith(".csv"));
    if (csvFiles.length === 0) {
        throw new Error("No CSV files found in output folder to zip");
    }

    // Create ZIP using PowerShell (synchronous to guarantee order)
    const cmd = "powershell -Command \"Compress-Archive -Path '" + OUTPUT_DIR + "\\\\*.csv' -DestinationPath '" + ZIP_PATH + "' -Force\"";

    execSync(cmd, { stdio: "pipe" });

    if (!fs.existsSync(ZIP_PATH)) {
        throw new Error("ZIP file was not created");
    }
}

// ─── Email (Synchronous via Outlook COM) ─────────────────────────────────────────

function sendEmail(counts) {
    const subject = "ACL Report - Added: " + counts.added + " | Removed: " + counts.removed + " | Changed: " + counts.changed;

    const body = [
        "ACL Comparison Report",
        "",
        "Added: " + counts.added,
        "Removed: " + counts.removed,
        "Changed: " + counts.changed,
        "Unchanged: " + counts.unchanged,
        "",
        "Detailed report attached in ZIP.",
        "",
        "Thanks."
    ].join("\r\n");

    // Write PowerShell script to temp file (avoids quoting issues)
    const psContent = [
        "$ol = New-Object -ComObject Outlook.Application",
        "$mail = $ol.CreateItem(0)",
        "$mail.To = 'biswa.acharya@zf.com'",
        "$mail.Subject = '" + subject.replace(/'/g, "''") + "'",
        "$mail.Body = @\"",
        body,
        "\"@",
        "$mail.Attachments.Add('" + ZIP_PATH.replace(/\\/g, "\\\\") + "')",
        "$mail.Send()",
        "Write-Host 'OK'"
    ].join("\r\n");

    fs.writeFileSync(PS_SCRIPT_PATH, psContent, "utf-8");

    try {
        execSync("powershell -ExecutionPolicy Bypass -File \"" + PS_SCRIPT_PATH + "\"", { stdio: "pipe" });
    } finally {
        // Clean up script file
        try { fs.unlinkSync(PS_SCRIPT_PATH); } catch (e) { /* ignore */ }
    }
}

// ─── Utility ────────────────────────────────────────────────────────────────────

function logDuration(startTime) {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log("\u23F1  Completed in " + elapsed + "s");
    console.log("═══════════════════════════════════════════════");
}

// ─── Run ────────────────────────────────────────────────────────────────────────

main();
