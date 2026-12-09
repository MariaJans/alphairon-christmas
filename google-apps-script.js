/**
 * Alpha Iron Christmas invite — Google Sheet storage for RSVPs.
 * This file does NOT run on the website. It is pasted into Google once:
 *
 * 1. Create a new Google Sheet (sheets.new) and name it e.g. "Alpha Iron RSVPs".
 * 2. In the sheet: Extensions > Apps Script. Delete what is there, paste this whole file.
 * 3. Replace PASTE-YOUR-SECRET-HERE below with a long random secret. Save.
 * 4. Deploy > New deployment > type "Web app".
 *      Execute as: Me        Who has access: Anyone
 *    Click Deploy, approve the permissions, and copy the "Web app URL".
 * 5. On Render set  SHEET_URL = that URL  and  SHEET_TOKEN = the same secret.
 *
 * If you edit this script later: Deploy > Manage deployments > edit > New version.
 */
const TOKEN = 'PASTE-YOUR-SECRET-HERE';
const HEADERS = ['Name', 'Phone', 'Attending', 'Extra guests', 'Answered'];

function getSheet() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  if (sh.getLastRow() === 0) {
    sh.appendRow(HEADERS);
    sh.getRange('A:B').setNumberFormat('@');          // names and phones stay plain text
    sh.getRange('E:E').setNumberFormat('@');
    sh.setFrozenRows(1);
  }
  return sh;
}
function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function digits(v) { return String(v).replace(/\D/g, ''); }
// Stop a value being read as a spreadsheet formula.
function safe(v) { v = String(v); return /^[=+\-@]/.test(v) ? "'" + v : v; }

function doPost(e) {
  const d = JSON.parse(e.postData.contents);
  if (d.token !== TOKEN) return out({ error: 'forbidden' });
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = getSheet();
    const row = [safe(d.name), safe(d.phone), d.attending === 'yes' ? 'yes' : 'no', Number(d.guests) || 0, String(d.at)];
    const phones = sh.getLastRow() > 1 ? sh.getRange(2, 2, sh.getLastRow() - 1, 1).getValues() : [];
    const i = phones.findIndex(function (r) { return digits(r[0]) === digits(d.phone); });
    if (i >= 0) sh.getRange(i + 2, 1, 1, row.length).setValues([row]);   // same phone = updated answer
    else sh.appendRow(row);
    return out({ ok: true });
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  if (e.parameter.token !== TOKEN) return out({ error: 'forbidden' });
  const sh = getSheet();
  const values = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues() : [];
  return out({
    rows: values.map(function (r) {
      return { name: String(r[0]), phone: String(r[1]), attending: String(r[2]), guests: Number(r[3]) || 0, at: String(r[4]) };
    })
  });
}
