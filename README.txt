ACL Automation Tool

---------------------------------------

✅ PURPOSE
Automatically compares two latest Windchill ACL CSV exports and sends report via email.

---------------------------------------

✅ SETUP

1. NODE
- Node is already included (node-v24 folder)
- No installation required

---------------------------------------

2. UPDATE EMAIL (IMPORTANT)

Open:
acl-automation/compare.js

Find:
$mail.To = 'your.email@company.com'

Replace with your email

---------------------------------------

3. OPTIONAL - CHECK DOWNLOADS PATH

By default, tool reads files from:
Downloads folder

If needed, update inside compare.js:

const downloadsPath = "C:\\Users\\YourUser\\Downloads";

---------------------------------------

✅ HOW IT WORKS

1. Export Windchill report (CSV)
2. Files are saved in Downloads
3. Tool automatically picks latest 2 files
4. Compares ACL data
5. Generates CSV reports
6. Creates ZIP
7. Sends email automatically

---------------------------------------

✅ SCHEDULER SETUP

Program/script:
node-v24.16.0-win-x64\\node.exe

Add arguments:
acl-automation\\compare.js

Start in:
<path-to-this-folder>\\ACL-TOOL

---------------------------------------

✅ DONE

No manual file handling required.