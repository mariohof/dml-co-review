import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { buildDemoDataset, DEMO_FILES, DEMO_IDS } from "@/lib/data/demo-data"
import { DEMO_XML_FILES } from "@/lib/data/demo-xml.generated"
import { writeEntriesCsv } from "@/lib/files/csv-writer"
import { runCheckinCheck } from "@/lib/rules/check/checkin"
import { deletedNotCheckedMessage, isDeletedNotCheckedHint } from "@/lib/rules/check/entry-rules"
import { errorCount, type Finding } from "@/lib/rules/check/types"
import type { XsdResult } from "@/lib/xsd/types"
import { readToolXlsx } from "./xml-check-xlsx.testutil"
import { checkXmlText, deletedCheckinDeviation } from "./xml-check"

/** QA PROJ-8 / PROJ-20 Refinement 2026-11-30 — Randfälle und Red Team zur Ausnahme für Einträge mit Eintragstyp d */

const BIKE_60 = readFileSync(join(process.cwd(), "docs/beispiele/issue-6.0/DML-S1000DBIKE-B6865-S-2024-00001_001-00.XML"), "utf8")
const BIKE_42 = readFileSync(join(process.cwd(), "docs/beispiele/issue-4.2/DML-S1000DBIKE-B6865-S-2016-00002_001-00.XML"), "utf8")
const DEMO_SEND = DEMO_XML_FILES[DEMO_FILES.send2]
const NOW = new Date(2027, 2, 5, 10, 0)
const valid = (issue: "2.3" | "4.2" | "6.0"): XsdResult => ({ state: "gueltig", issue })
const errorGroups = (findings: Finding[]) => [...new Set(findings.filter((f) => f.severity === "fehler").map((f) => f.group))].sort()
const firstDeleted = (xml: string, edit: (entry: string) => string) => xml.replace(/<dmentry type="d">[\s\S]*?<\/dmentry>/, edit)

describe("Issue 4.2 / 6.0: dmlEntryType=\"d\" wird erkannt", () => {
  it("6.0-Beispiel: ohne Eintragstyp E/I-Fehler (Ausgangslage), alle Einträge d → keine E/I-Fehler, Sammelhinweis mit Gesamtzahl", () => {
    const before = checkXmlText("bike.xml", "6.0", BIKE_60, valid("6.0"), NOW)
    expect(errorGroups(before.report.findings)).toEqual(expect.arrayContaining(["E"]))
    const allDeleted = BIKE_60.replace(/<dmlEntry>/g, '<dmlEntry dmlEntryType="d">')
    const result = checkXmlText("bike.xml", "6.0", allDeleted, valid("6.0"), NOW)
    expect(errorGroups(result.report.findings)).not.toContain("E")
    expect(errorGroups(result.report.findings)).not.toContain("I")
    expect(result.report.findings).toContainEqual({ severity: "hinweis", group: "F", message: deletedNotCheckedMessage(result.candidates.length, "werkzeug") })
    expect(result.summary.modelic).toBe("")
    expect(readToolXlsx(result.xlsx!).candidates.every((c) => c.fields.dmentryType === "d" && c.fields.type === "deleted")).toBe(true)
  })

  it("4.2-Beispiel: alle Einträge d → keine Fehler aus A, B, D, E, I", () => {
    const allDeleted = BIKE_42.replace(/<dmlEntry>/g, '<dmlEntry dmlEntryType="d">')
    const result = checkXmlText("bike.xml", "4.2", allDeleted, valid("4.2"), NOW)
    expect(errorGroups(result.report.findings).filter((g) => ["A", "B", "D", "E", "I"].includes(g))).toEqual([])
  })
})

describe("Werkzeug: Randfälle", () => {
  it("d-Eintrag mit unvollständigem Datum (nur Jahr): kein Fehler, nicht ergänzt, zweiter Hinweis (Check-in würde abweisen)", () => {
    const xml = firstDeleted(DEMO_SEND, (e) => e.replace(/<\/dmtitle>/, '</dmtitle><issdate day="" month="" year="2027"></issdate>'))
    const result = checkXmlText("send.xml", "2.3", xml, valid("2.3"), NOW)
    expect(errorCount(result.report)).toBe(0)
    expect(result.report.findings).toContainEqual({ severity: "hinweis", group: "B", message: deletedCheckinDeviation(1) })
  })

  it("d-Eintrag mit security 1: kein zweiter Hinweis, weil der Check-in führende Nullen auffüllt", () => {
    const xml = firstDeleted(DEMO_SEND, (e) => e.replace(/<security class="01"\/>/, '<security class="1"/>'))
    const result = checkXmlText("send.xml", "2.3", xml, valid("2.3"), NOW)
    expect(errorCount(result.report)).toBe(0)
    expect(result.report.findings.some((f) => f.message.includes("weichen Format oder Pflichtfelder ab"))).toBe(false)
  })

  it("d-Eintrag mit Ausgabetyp, aber ohne Ausgabenummer: kein doppelter Hinweis (nur der zweite d-Hinweis)", () => {
    const xml = firstDeleted(DEMO_SEND, (e) => e.replace(/<\/dmtitle>/, '</dmtitle><issno issno="" type="deleted"></issno>'))
    const result = checkXmlText("send.xml", "2.3", xml, valid("2.3"), NOW)
    const messages = result.report.findings.map((f) => f.message)
    expect(messages.some((m) => m.includes("beim Check-in sind sie Pflicht"))).toBe(false)
    expect(messages).toContain(deletedCheckinDeviation(1))
  })

  it("Eintragstyp mit Leerzeichen im XML-Attribut („ d “) gilt nicht als gelöscht: Formatfehler A, Eintrag wird geprüft", () => {
    const xml = DEMO_SEND.replace(/<dmentry type="d">/, '<dmentry type=" d ">')
    const result = checkXmlText("send.xml", "2.3", xml, valid("2.3"), NOW)
    // Der XML-Leser übernimmt den Attributwert unverändert (anders als der CSV-/Excel-Leser)
    expect(result.candidates[0].fields.dmentryType).toBe(" d ")
    expect(result.report.findings).toContainEqual(expect.objectContaining({ severity: "fehler", group: "A", field: "dmentryType" }))
    expect(result.report.findings).toContainEqual({ severity: "hinweis", group: "F", message: deletedNotCheckedMessage(10, "werkzeug") })
  })

  it("Werkzeug prüft Typ-Regel F nicht: d + Ausgabetyp new ohne Fehler; der Check-in der Excel-Datei weist ab (F) — dokumentiertes Verhalten", () => {
    const xml = firstDeleted(DEMO_SEND, (e) => e.replace(/<\/dmtitle>/, '</dmtitle><issno issno="001" type="new"></issno><issdate day="01" month="02" year="2027"></issdate>'))
    const result = checkXmlText("send.xml", "2.3", xml, valid("2.3"), NOW)
    expect(errorCount(result.report)).toBe(0)
    const rows = readToolXlsx(result.xlsx!).candidates.map((c, i) => ({ id: `e${i}`, status: "in_bearbeitung" as const, fields: c.fields }))
    const checkin = runCheckinCheck(writeEntriesCsv(rows), { systemModelic: "PHUNGUN", snapshot: rows })
    expect(errorGroups(checkin.report.findings)).toEqual(["F"])
  })
})

describe("Check-in: Randfälle", () => {
  const demo = buildDemoDataset()
  const vehicle = demo.entries.filter((e) => e.dmrlId === DEMO_IDS.dmrlVehicle).map(({ id, status, fields }) => ({ id, status, fields }))

  it("Leerzeichen um d in der CSV werden entfernt: „ d “ gilt als gelöscht (kein MI-Fehler, Sammelhinweis)", () => {
    const rows = structuredClone(vehicle)
    Object.assign(rows[0].fields, { dmentryType: "d", type: "deleted", modelic: "OTHERMI" })
    const csv = writeEntriesCsv(rows).replace(/\r\nd;OTHERMI;/, "\r\n d ;OTHERMI;")
    expect(csv).toContain(" d ;OTHERMI;")
    const result = runCheckinCheck(csv, { systemModelic: "GTFDEMO", snapshot: rows })
    expect(errorGroups(result.report.findings)).not.toContain("D")
    expect(result.report.findings.filter(isDeletedNotCheckedHint)).toHaveLength(1)
  })

  it("Eintragstyp von d auf c geändert: Eintrag wird wieder voll geprüft (MI-Fehler)", () => {
    const snapshot = structuredClone(vehicle)
    Object.assign(snapshot[0].fields, { dmentryType: "d", type: "deleted", modelic: "OTHERMI" })
    const file = structuredClone(snapshot)
    Object.assign(file[0].fields, { dmentryType: "c", type: "changed" })
    const result = runCheckinCheck(writeEntriesCsv(file), { systemModelic: "GTFDEMO", snapshot })
    expect(errorGroups(result.report.findings)).toContain("D")
    expect(result.report.findings.filter(isDeletedNotCheckedHint)).toEqual([])
  })

  it("Datei einer anderen DMRL nur mit d-Einträgen und fremdem MI: fällt über Regel F (fehlende Einträge) auf", () => {
    const foreign = demo.entries
      .filter((e) => e.dmrlId === DEMO_IDS.dmrlPhungun)
      .map(({ id, status, fields }) => ({ id, status, fields: { ...fields, dmentryType: "d", type: "deleted" } }))
    const result = runCheckinCheck(writeEntriesCsv(foreign), { systemModelic: "GTFDEMO", snapshot: vehicle })
    expect(errorGroups(result.report.findings)).toContain("F")
    expect(errorGroups(result.report.findings)).not.toContain("D")
  })
})
