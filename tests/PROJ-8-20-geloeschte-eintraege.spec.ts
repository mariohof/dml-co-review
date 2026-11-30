import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, type Page } from "@playwright/test"

import { checkOutXlsxToCsv, startAs } from "./helpers"

/** PROJ-8 / PROJ-20 Refinement 2026-11-30: Einträge mit Eintragstyp d ohne inhaltliche Prüfung — Werkzeug mit echter XSD-Prüfung */

const REPLY = readFileSync(join(__dirname, "..", "public", "demo-dateien", "DML-PHUNGUN-C1234-C-2026-00002_001-00.XML"), "utf8")

/** Erster d-Eintrag erhält SNS/Discode des ersten n-Eintrags (anderes itemloc → eigener DMC), andere Benennung und anderen Info Name */
const conflictInFirstDeleted = (xml: string) =>
  xml.replace(/<dmentry type="d">[\s\S]*?<\/dmentry>/, (entry) =>
    entry
      .replace(/<chapnum>A00<\/chapnum>/, "<chapnum>A05</chapnum>")
      .replace(/<section>0<\/section>/, "<section>4</section>")
      .replace(/<subject>1000<\/subject>/, "<subject>0000</subject>")
      .replace(/<discode>00<\/discode>/, "<discode>01</discode>")
      .replace(/<itemloc>A<\/itemloc>/, "<itemloc>B</itemloc>")
      .replace(/<techname>[^<]*<\/techname>/, "<techname>Andere Benennung</techname>")
      .replace(/<infoname>[^<]*<\/infoname>/, "<infoname>Anderer Info Name</infoname>")
  )

async function checkContent(page: Page, content: string) {
  await page.goto("/xml-pruefung")
  await page.getByRole("combobox", { name: "S1000D-Issue" }).click()
  await page.getByRole("option", { name: "Issue 2.3" }).click()
  await page.getByLabel("XML-Datei zur Prüfung").setInputFiles({ name: "reply-d.xml", mimeType: "application/xml", buffer: Buffer.from(content, "utf8") })
  await page.getByRole("button", { name: "Prüfen" }).click()
}

test("Konflikt nur im d-Eintrag: keine Fehler, Sammelhinweis, Excel-Datei ohne Fehlerwarnung", async ({ page }) => {
  await startAs(page, "Ben Bearbeiter")
  await checkContent(page, conflictInFirstDeleted(REPLY))
  await expect(page.getByText("0 Fehler, 2 Hinweise")).toBeVisible()
  await expect(page.getByText(/11 Einträge mit Eintragstyp d \(gelöscht\) wurden nicht inhaltlich geprüft/).first()).toBeVisible()
  await expect(page.getByText(/ein Check-in wird abgewiesen/)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Excel-Datei herunterladen" })).toBeEnabled()
})

test("derselbe Konflikt mit Eintragstyp n: Fehler SNS → Tech Name und Infocode → Info Name", async ({ page }) => {
  await startAs(page, "Ben Bearbeiter")
  await checkContent(page, conflictInFirstDeleted(REPLY).replace(/<dmentry type="d">/, '<dmentry type="n">'))
  await expect(page.getByText(/unterschiedliche Tech Names/).first()).toBeVisible()
  await expect(page.getByText(/unterschiedliche Info Names/).first()).toBeVisible()
  await expect(page.getByText(/10 Einträge mit Eintragstyp d \(gelöscht\) wurden nicht inhaltlich geprüft/).first()).toBeVisible()
  await expect(page.getByText(/ein Check-in wird abgewiesen/)).toBeVisible()
})

// ------------------------------------------------------------------ QA 2026-11-30: REPLY-Dialog

test("REPLY-Import (Demo PHUNGUN): Hinweis zu 11 d-Einträgen im Dialog, Übernahme möglich, DMRL danach in Bearbeitung", async ({ page }) => {
  await startAs(page, "Anna Bearbeitung")
  await page.goto("/dmrl/dmrl-phungun")
  await page.getByRole("toolbar", { name: "Aktionen" }).getByRole("button", { name: "REPLY", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("XML-Datei für den REPLY-Import").setInputFiles({ name: "DML-PHUNGUN-C1234-C-2026-00002_001-00.XML", mimeType: "application/xml", buffer: Buffer.from(REPLY, "utf8") })
  await expect(dialog.getByText("XSD-Prüfung bestanden (S1000D Issue 2.3)")).toBeVisible()
  await expect(dialog.getByText("Hinweis — die Übernahme ist trotzdem möglich")).toBeVisible()
  await expect(dialog.getByText("11 Einträge mit Eintragstyp d (gelöscht) wurden nicht inhaltlich geprüft (Format, Pflichtfelder, MI, SNS/Benennung, Infocode/Infoname).")).toBeVisible()
  await dialog.getByRole("button", { name: "Übernehmen" }).click()
  await expect(dialog).toBeHidden()
})

test("REPLY mit geänderter Benennung in einem d-Eintrag: Regel G meldet die Änderung gegenüber dem SEND, keine Übernahme", async ({ page }) => {
  await startAs(page, "Anna Bearbeitung")
  await page.goto("/dmrl/dmrl-phungun")
  await page.getByRole("toolbar", { name: "Aktionen" }).getByRole("button", { name: "REPLY", exact: true }).click()
  const dialog = page.getByRole("dialog")
  const changed = REPLY.replace(/(<dmentry type="d">[\s\S]*?<techname>)[^<]*/, "$1Geänderte Benennung")
  await dialog.getByLabel("XML-Datei für den REPLY-Import").setInputFiles({ name: "reply-g.XML", mimeType: "application/xml", buffer: Buffer.from(changed, "utf8") })
  await expect(dialog.getByText(/Feld techname wurde gegenüber dem SEND verändert/).first()).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Übernehmen" })).toHaveCount(0)
})

// ------------------------------------------------------------------ QA 2026-11-30: Check-in-Dialog

/** Check-out der Fahrzeug-DMRL; ändert beim ersten Eintrag, dessen SNS/Discode ein weiterer Eintrag teilt, Eintragstyp und Benennung */
async function checkInWithSnsConflict(page: Page, entryType: "d" | "c") {
  await page.goto("/dmrl/dmrl-gtfdemo")
  const toolbar = page.getByRole("toolbar", { name: "Aktionen" })
  await toolbar.getByRole("button", { name: "Check-out" }).click()
  const downloadPromise = page.waitForEvent("download")
  await page.getByRole("alertdialog").getByRole("button", { name: "Auschecken" }).click()
  const lines = checkOutXlsxToCsv(readFileSync((await (await downloadPromise).path())!)).split("\r\n")
  const header = lines[0].replace(/^﻿/, "").split(";")
  const col = (name: string) => header.indexOf(name)
  const snsKey = (line: string) => ["modelic", "sdc", "chapnum", "section", "subsect", "subject", "discode", "discodev"].map((n) => line.split(";")[col(n)]).join("|")
  const rows = lines.slice(1).filter(Boolean)
  const index = rows.findIndex((r) => rows.filter((o) => snsKey(o) === snsKey(r)).length > 1)
  expect(index).toBeGreaterThanOrEqual(0)
  const cells = rows[index].split(";")
  cells[col("dmentryType")] = entryType
  cells[col("type")] = entryType === "d" ? "deleted" : "changed"
  cells[col("techname")] = "Andere Benennung"
  lines[index + 1] = cells.join(";")
  await toolbar.getByRole("button", { name: "Check-in" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Datei für den Check-in").setInputFiles({ name: "DML-GTFDEMO-D0815-C-2026.csv", mimeType: "text/csv", buffer: Buffer.from(lines.join("\r\n")) })
  return dialog
}

test("Check-in: abweichende Benennung nur im d-Eintrag → kein Fehler, Hinweis „1 Eintrag mit Eintragstyp d …“, Übernahme möglich", async ({ page }) => {
  await startAs(page, "Ben Bearbeiter")
  const dialog = await checkInWithSnsConflict(page, "d")
  await expect(dialog.getByText("1 Eintrag mit Eintragstyp d (gelöscht) wurde nicht auf MI, SNS/Benennung und Infocode/Infoname geprüft.").first()).toBeVisible()
  await expect(dialog.getByText("Check-in nicht möglich")).toHaveCount(0)
  await expect(dialog.getByText(/unterschiedliche Tech Names/)).toHaveCount(0)
})

test("Check-in: dieselbe Änderung mit Eintragstyp c → Fehler SNS → Tech Name, Check-in nicht möglich", async ({ page }) => {
  await startAs(page, "Ben Bearbeiter")
  const dialog = await checkInWithSnsConflict(page, "c")
  await expect(dialog.getByText("Check-in nicht möglich").first()).toBeVisible()
  await expect(dialog.getByText(/unterschiedliche Tech Names/).first()).toBeVisible()
})
