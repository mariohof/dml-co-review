import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, type Page } from "@playwright/test"

import { startAs } from "./helpers"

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
