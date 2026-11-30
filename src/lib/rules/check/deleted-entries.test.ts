import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { buildDemoDataset, DEMO_FILES, DEMO_IDS } from "@/lib/data/demo-data"
import { DEMO_XML_FILES } from "@/lib/data/demo-xml.generated"
import { parseDml23 } from "@/lib/data/dml-parser-2-3"
import type { EntrySnapshot } from "@/lib/data/schema"
import { deriveIssueType } from "@/lib/dmrl/issue-type"
import { writeEntriesCsv } from "@/lib/files/csv-writer"
import { checkXmlText, deletedCheckinDeviation } from "@/lib/workflows/xml-check"
import { readToolXlsx } from "@/lib/workflows/xml-check-xlsx.testutil"
import type { XsdResult } from "@/lib/xsd/types"
import { runCheckinCheck } from "./checkin"
import { deletedNotCheckedMessage, isDeletedEntry, isDeletedNotCheckedHint } from "./entry-rules"
import { runReplyCheck, type ReplyContext } from "./reply"
import { errorCount, type Finding } from "./types"

/**
 * PROJ-8 / PROJ-20 Refinement 2026-11-30: Einträge mit Eintragstyp `d` ohne inhaltliche Prüfung.
 * Überall entfallen D (MI), E, I — auch als Vergleichspartner; A/B nur im REPLY und Werkzeug; C, F, G, H bleiben.
 */

const groups = (findings: Finding[], severity: Finding["severity"] = "fehler") =>
  findings.filter((f) => f.severity === severity).map((f) => f.group)

// ------------------------------------------------------------------ Check-in

const demo = buildDemoDataset()
const vehicle: EntrySnapshot[] = demo.entries
  .filter((e) => e.dmrlId === DEMO_IDS.dmrlVehicle)
  .map(({ id, status, fields }) => ({ id, status, fields }))

/** Fahrzeug-DMRL, Eintrag 0 mit Eintragstyp `entryType` (passender Ausgabetyp); unverändert gegenüber dem Stand (Snapshot = Datei) */
function checkin(entryType: string, change: (rows: EntrySnapshot[]) => void = () => {}) {
  const rows = structuredClone(vehicle)
  Object.assign(rows[0].fields, { dmentryType: entryType, type: deriveIssueType(entryType.toLowerCase()) })
  change(rows)
  return runCheckinCheck(writeEntriesCsv(rows), { systemModelic: "GTFDEMO", snapshot: rows })
}

/** Eintrag 1 erhält SNS/Discode und Benennung von Eintrag 0 (anderer Infocode → eigener DMC); Eintrag 0 erhält eine andere Benennung → Konflikt E */
const snsConflict = (rows: EntrySnapshot[]) => {
  const { sdc, chapnum, section, subsect, subject, discode, discodev, infoname, techname } = rows[0].fields
  Object.assign(rows[1].fields, { sdc, chapnum, section, subsect, subject, discode, discodev, incode: "999", infoname, techname })
  rows[0].fields.techname = "Andere Benennung"
}
/** Eintrag 1 erhält den Infocode von Eintrag 0 mit anderem Info Name → Konflikt I */
const infocodeConflict = (rows: EntrySnapshot[]) => {
  Object.assign(rows[1].fields, { incode: rows[0].fields.incode, incodev: rows[0].fields.incodev, infoname: "Anderer Info Name" })
}

describe("Check-in: Einträge mit Eintragstyp d", () => {
  it("SNS → Tech Name: kein Fehler beim d-Eintrag und beim anderen Eintrag; ohne d wie bisher Fehler", () => {
    expect(groups(checkin("d", snsConflict).report.findings)).not.toContain("E")
    expect(groups(checkin("c", snsConflict).report.findings)).toContain("E")
  })

  it("Infocode → Info Name: kein Fehler mit d; ohne d wie bisher Fehler", () => {
    expect(groups(checkin("d", infocodeConflict).report.findings)).not.toContain("I")
    expect(groups(checkin("c", infocodeConflict).report.findings)).toContain("I")
  })

  it("MI des Systems: kein Fehler beim d-Eintrag; ohne d wie bisher Fehler", () => {
    const otherMi = (rows: EntrySnapshot[]) => void (rows[0].fields.modelic = "OTHERMI")
    expect(groups(checkin("d", otherMi).report.findings)).not.toContain("D")
    expect(groups(checkin("c", otherMi).report.findings)).toContain("D")
  })

  it("Format und Pflichtfelder bleiben beim Check-in (chapnum A5B7, leeres rpc)", () => {
    const result = checkin("d", (rows) => Object.assign(rows[0].fields, { chapnum: "A5B7", rpc: "" }))
    expect(result.report.findings).toContainEqual(expect.objectContaining({ severity: "fehler", group: "A", field: "chapnum" }))
    expect(result.report.findings).toContainEqual(expect.objectContaining({ severity: "fehler", group: "B", field: "rpc" }))
  })

  it("führende Nullen werden beim d-Eintrag weiter aufgefüllt (issno 1 → 001, Hinweis)", () => {
    const result = checkin("d", (rows) => void (rows[0].fields.issno = "1"))
    expect(errorCount(result.report)).toBe(0)
    expect(result.report.findings).toContainEqual(expect.objectContaining({ severity: "hinweis", group: "A", field: "issno" }))
  })

  it("doppelter DMC mit d-Beteiligung bleibt Fehler C", () => {
    const result = checkin("d", (rows) => void (rows[1].fields = { ...rows[0].fields, dmentryType: "n", type: "new" }))
    expect(groups(result.report.findings).filter((g) => g === "C")).toHaveLength(2)
  })

  it("Typ-Regel F bleibt: d mit Ausgabetyp new ist ein Fehler", () => {
    const result = checkin("d", (rows) => void (rows[0].fields.type = "new"))
    expect(groups(result.report.findings)).toContain("F")
  })

  it("Sammelhinweis mit Anzahl (Check-in-Text), nur bei d-Einträgen; blockiert nicht", () => {
    const result = checkin("d", (rows) => void Object.assign(rows[1].fields, { dmentryType: "d", type: "deleted" }))
    expect(errorCount(result.report)).toBe(0)
    expect(result.report.findings.filter(isDeletedNotCheckedHint)).toEqual([
      { severity: "hinweis", group: "F", message: deletedNotCheckedMessage(2, "checkin") },
    ])
    expect(deletedNotCheckedMessage(2, "checkin")).toBe("2 Einträge mit Eintragstyp d (gelöscht) wurden nicht auf MI, SNS/Benennung und Infocode/Infoname geprüft.")
    expect(deletedNotCheckedMessage(1, "checkin")).toBe("1 Eintrag mit Eintragstyp d (gelöscht) wurde nicht auf MI, SNS/Benennung und Infocode/Infoname geprüft.")
    expect(checkin("n").report.findings.filter(isDeletedNotCheckedHint)).toEqual([])
  })

  it("Eintragstyp D (Großbuchstabe) gilt nicht als gelöscht: Formatfehler A und weiterhin Konflikt E", () => {
    const findings = checkin("D", snsConflict).report.findings
    expect(findings).toContainEqual(expect.objectContaining({ severity: "fehler", group: "A", field: "dmentryType" }))
    expect(groups(findings)).toContain("E")
    expect(findings.filter(isDeletedNotCheckedHint)).toEqual([])
  })
})

// ------------------------------------------------------------------ REPLY und Werkzeug (gleiche Datei)

const ROOT = join(__dirname, "..", "..", "..", "..")
const demoReply = readFileSync(join(ROOT, "public/demo-dateien/DML-PHUNGUN-C1234-C-2026-00002_001-00.XML"), "utf8")
const send2 = parseDml23(DEMO_XML_FILES[DEMO_FILES.send2])

/** Ersetzt im ersten Eintrag mit Eintragstyp `d` den Inhalt eines Elements */
const editFirstDeleted = (xml: string, edit: (entry: string) => string) => xml.replace(/<dmentry type="d">[\s\S]*?<\/dmentry>/, edit)
/** Erster d-Eintrag erhält SNS/Discode des ersten n-Eintrags (A05-4-0-0000-01A), anderes itemloc → eigener DMC → Konflikt E */
const sameSnsAsFirstNew = (entry: string) =>
  entry
    .replace(/<chapnum>A00<\/chapnum>/, "<chapnum>A05</chapnum>")
    .replace(/<section>0<\/section>/, "<section>4</section>")
    .replace(/<subject>1000<\/subject>/, "<subject>0000</subject>")
    .replace(/<discode>00<\/discode>/, "<discode>01</discode>")
    .replace(/<itemloc>A<\/itemloc>/, "<itemloc>B</itemloc>")
const otherInfoname = (entry: string) => entry.replace(/<infoname>[^<]*<\/infoname>/, "<infoname>Anderer Info Name</infoname>")

/** REPLY-Prüfung; der letzte SEND enthält dieselben Felder wie der REPLY, damit Regel G nur echte Abweichungen meldet */
function reply(xml: string, sendEntriesFrom: string = xml) {
  const context: ReplyContext = {
    issue: "2.3",
    systemModelic: "PHUNGUN",
    dmlType: "c",
    dmrlStatus: "gesendet",
    lastSend: { dmlc: send2.header.dmlc, partnerCode: "C1234", entries: parseDml23(sendEntriesFrom).entries },
    archivedReplies: [],
  }
  return runReplyCheck(xml, context)
}

describe("REPLY: Einträge mit Eintragstyp d", () => {
  it("Demo-REPLY: keine Fehler, Sammelhinweis für 11 d-Einträge (REPLY-Text)", () => {
    const result = reply(demoReply)
    expect(errorCount(result.report)).toBe(0)
    expect(result.report.findings).toEqual([{ severity: "hinweis", group: "F", message: deletedNotCheckedMessage(11, "reply") }])
  })

  it("SNS → Tech Name und Infocode → Info Name: kein Fehler mit d; derselbe Konflikt mit n wird gemeldet", () => {
    const withD = editFirstDeleted(demoReply, (e) => otherInfoname(sameSnsAsFirstNew(e)).replace(/<techname>[^<]*</, "<techname>Andere Benennung<"))
    expect(groups(reply(withD).report.findings)).toEqual([])
    const withN = withD.replace(/<dmentry type="d">/, '<dmentry type="n">')
    const found = groups(reply(withN).report.findings)
    expect(found).toContain("E")
    expect(found).toContain("I")
  })

  it("MI, Format und Pflichtfelder: kein Fehler beim d-Eintrag", () => {
    const xml = editFirstDeleted(demoReply, (e) =>
      e.replace(/<modelic>PHUNGUN<\/modelic>/, "<modelic>OTHERMI</modelic>").replace(/<chapnum>A00<\/chapnum>/, "<chapnum>A5B7</chapnum>").replace(/<rpc>D7177<\/rpc>/, "<rpc></rpc>")
    )
    expect(groups(reply(xml).report.findings)).toEqual([])
  })

  it("Regel H bleibt: d-Eintrag ohne Antwort bzw. mit n ohne Begründung", () => {
    const noAnswer = editFirstDeleted(demoReply, (e) => e.replace(/<answer answer="y">[\s\S]*?<\/answer>/, ""))
    expect(reply(noAnswer).report.findings).toContainEqual(expect.objectContaining({ group: "H", message: "Antwort fehlt." }))
    const noReason = editFirstDeleted(demoReply, (e) => e.replace(/<answer answer="y">/, '<answer answer="n">'))
    expect(reply(noReason).report.findings).toContainEqual(expect.objectContaining({ group: "H", message: "Begründung fehlt." }))
  })

  it("Regel G bleibt: geändertes Feld eines d-Eintrags gegenüber dem SEND ist ein Fehler", () => {
    const changed = editFirstDeleted(demoReply, (e) => e.replace(/<techname>[^<]*</, "<techname>Geändert<"))
    expect(reply(changed, demoReply).report.findings).toContainEqual(expect.objectContaining({ group: "G", field: "techname" }))
  })

  it("doppelter DMC mit d-Beteiligung bleibt Fehler C", () => {
    const duplicate = editFirstDeleted(demoReply, (e) => sameSnsAsFirstNew(e).replace(/<itemloc>B<\/itemloc>/, "<itemloc>A</itemloc>"))
    expect(groups(reply(duplicate).report.findings)).toContain("C")
  })
})

const VALID: XsdResult = { state: "gueltig", issue: "2.3" }
const NOW = new Date(2027, 2, 5, 10, 0)
const DEMO_SEND = DEMO_XML_FILES[DEMO_FILES.send2]
const tool = (xml: string) => checkXmlText("send.XML", "2.3", xml, VALID, NOW)

describe("Werkzeug: Einträge mit Eintragstyp d", () => {
  it("SNS/Infocode-Konflikt nur im d-Eintrag: „Keine Fehler“, Sammelhinweis; mit n: Fehler E und I", () => {
    const withD = editFirstDeleted(DEMO_SEND, (e) => otherInfoname(sameSnsAsFirstNew(e)).replace(/<techname>[^<]*</, "<techname>Andere Benennung<"))
    const result = tool(withD)
    expect(errorCount(result.report)).toBe(0)
    expect(result.report.findings).toContainEqual({ severity: "hinweis", group: "F", message: deletedNotCheckedMessage(11, "werkzeug") })
    const found = groups(tool(withD.replace(/<dmentry type="d">/, '<dmentry type="n">')).report.findings)
    expect(found).toContain("E")
    expect(found).toContain("I")
  })

  it("MI, Format und Pflichtfelder im d-Eintrag: kein Fehler, Originalwerte in der Excel-Datei, zweiter Hinweis für den Check-in", () => {
    const xml = editFirstDeleted(DEMO_SEND, (e) =>
      e.replace(/<modelic>PHUNGUN<\/modelic>/, "<modelic>OTHERMI</modelic>").replace(/<chapnum>A00<\/chapnum>/, "<chapnum>A5B7</chapnum>").replace(/<rpc>D7177<\/rpc>/, "<rpc></rpc>")
    )
    const result = tool(xml)
    expect(errorCount(result.report)).toBe(0)
    expect(result.summary.modelic).toBe("PHUNGUN")
    expect(result.report.findings).toContainEqual({ severity: "hinweis", group: "B", message: deletedCheckinDeviation(1) })
    expect(deletedCheckinDeviation(1)).toBe("Bei 1 Eintrag mit Eintragstyp d weichen Format oder Pflichtfelder ab — beim Check-in ist das ein Fehler.")
    const row = readToolXlsx(result.xlsx!).candidates.find((c) => c.fields.modelic === "OTHERMI")!
    expect(row.fields).toMatchObject({ dmentryType: "d", chapnum: "A5B7", rpc: "", type: "deleted" })
  })

  it("fehlende Ausgabedaten bei d-Einträgen: ergänzt, kein zweiter Hinweis", () => {
    const result = tool(DEMO_SEND)
    expect(result.report.findings.some((f) => f.message === deletedCheckinDeviation(11) || f.message.includes("weichen Format oder Pflichtfelder ab"))).toBe(false)
    const deleted = readToolXlsx(result.xlsx!).candidates.filter(isDeletedEntry)
    expect(deleted).toHaveLength(11)
    expect(deleted.every((c) => c.fields.type === "deleted" && c.fields.issno === "001" && c.fields.year === "2027")).toBe(true)
  })

  it("doppelter DMC mit d-Beteiligung bleibt Fehler C", () => {
    const duplicate = editFirstDeleted(DEMO_SEND, (e) => sameSnsAsFirstNew(e).replace(/<itemloc>B<\/itemloc>/, "<itemloc>A</itemloc>"))
    expect(groups(tool(duplicate).report.findings)).toContain("C")
  })

  it("alle Einträge d: keine inhaltliche Prüfung, Datei-MI leer, Sammelhinweis mit Gesamtzahl", () => {
    const result = tool(DEMO_SEND.replace(/<dmentry type="n">/g, '<dmentry type="d">'))
    expect(errorCount(result.report)).toBe(0)
    expect(result.summary.modelic).toBe("")
    expect(result.report.findings).toContainEqual({ severity: "hinweis", group: "F", message: deletedNotCheckedMessage(32, "werkzeug") })
  })

  it("Excel-Datei mit Konflikt nur im d-Eintrag besteht die Regelprüfung des Check-ins (D/E/I entfallen auch dort)", () => {
    const withD = editFirstDeleted(DEMO_SEND, (e) => otherInfoname(sameSnsAsFirstNew(e)).replace(/<techname>[^<]*</, "<techname>Andere Benennung<"))
    const rows = readToolXlsx(tool(withD).xlsx!).candidates.map((c, i) => ({ id: `e${i}`, status: "in_bearbeitung" as const, fields: c.fields }))
    const result = runCheckinCheck(writeEntriesCsv(rows), { systemModelic: "PHUNGUN", snapshot: rows })
    expect(groups(result.report.findings)).toEqual([])
  })
})
