"""Writes the small .xlsx workbooks the catalog import tests read (F4-12, ADR 0139).

The files are built by hand from their XML, with the standard library only, so every byte of a fixture can be read
here: no real store data, and the malicious ones are exactly as malicious as they look. Run it from this folder:

    python make_fixtures.py
"""

from __future__ import annotations

import zipfile
from pathlib import Path

HERE = Path(__file__).parent
NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
REL_NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
SHEET_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"
WORKBOOK_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
MACRO_WORKBOOK_TYPE = "application/vnd.ms-excel.sheet.macroEnabled.main+xml"

# Style 0 is General; 1 pads codes with zeros; 2 is a percentage; 3 is a date.
STYLES = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet {NS}>
<numFmts count="3"><numFmt numFmtId="164" formatCode="0000000"/><numFmt numFmtId="165" formatCode="0%"/>
<numFmt numFmtId="166" formatCode="dd/mm/yyyy"/></numFmts>
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="1"><fill><patternFill patternType="none"/></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
</styleSheet>"""


def text(ref: str, value: str) -> str:
    """A cell written as text, inline, so its leading zeros stay."""
    return f'<c r="{ref}" t="inlineStr"><is><t>{value}</t></is></c>'


def number(ref: str, value: str, style: int = 0) -> str:
    """A cell holding a number exactly as Excel writes it in the file."""
    return f'<c r="{ref}" s="{style}"><v>{value}</v></c>'


def sheet_xml(rows: list[tuple[int, list[str]]], prolog: str = "") -> str:
    body = "".join(f'<row r="{number_}">{"".join(cells)}</row>' for number_, cells in rows)
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>{prolog}<worksheet {NS}><sheetData>{body}</sheetData></worksheet>'


def write(name: str, sheets: list[tuple[str, str, str]], *, workbook_type: str = WORKBOOK_TYPE,
          extra: dict[str, bytes | str] | None = None, compress: int = zipfile.ZIP_DEFLATED) -> None:
    """Writes a workbook: each sheet is (name, state, xml), state being visible or hidden."""
    overrides = "".join(
        f'<Override PartName="/xl/worksheets/sheet{index}.xml" ContentType="{SHEET_TYPE}"/>'
        for index in range(1, len(sheets) + 1))
    content_types = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="{workbook_type}"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
{overrides}</Types>"""
    root_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""
    sheet_tags = "".join(
        f'<sheet name="{sheet_name}" sheetId="{index}" state="{state}" r:id="rId{index}"/>'
        for index, (sheet_name, state, _) in enumerate(sheets, start=1))
    workbook = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook {NS} {REL_NS}><sheets>{sheet_tags}</sheets></workbook>"""
    sheet_rels = "".join(
        f'<Relationship Id="rId{index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{index}.xml"/>'
        for index in range(1, len(sheets) + 1))
    styles_id = len(sheets) + 1
    workbook_rels = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{sheet_rels}
<Relationship Id="rId{styles_id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"""
    with zipfile.ZipFile(HERE / name, "w", compression=compress) as archive:
        archive.writestr("[Content_Types].xml", content_types)
        archive.writestr("_rels/.rels", root_rels)
        archive.writestr("xl/workbook.xml", workbook)
        archive.writestr("xl/_rels/workbook.xml.rels", workbook_rels)
        archive.writestr("xl/styles.xml", STYLES)
        for index, (_, _, xml) in enumerate(sheets, start=1):
            archive.writestr(f"xl/worksheets/sheet{index}.xml", xml)
        for part, data in (extra or {}).items():
            archive.writestr(part, data)


TITLES = (1, [text("A1", "Código"), text("B1", "Descripción"), text("C1", "Precio Venta"), text("D1", "Unidad"),
              text("E1", "IVA"), text("F1", "Existencia"), text("G1", "Alta")])

PRODUCTS = sheet_xml([
    TITLES,
    # A code written as text keeps its zeros; a percentage cell holds 0.16 and shows 16%; a date column is read
    # but left out.
    (2, [text("A2", "0075010000001"), text("B2", "Libro martillo"), number("C2", "135.5"), text("D2", "pieza"),
         number("E2", "0.16", 2), number("F2", "4"), number("G2", "45292", 3)]),
    # A code stored as a number with a format of zeros gets them back.
    (3, [number("A3", "12345", 1), text("B3", "Libro cable"), number("C3", "12.5"), text("D3", "metro")]),
    # The price is a formula: the reader keeps the value Excel saved, with its binary noise rounded away.
    (4, [text("A4", "LIB-04"), text("B4", "Libro pinzas"),
         '<c r="C4"><f>17.2327586206896*1.16</f><v>19.989999999999998</v></c>']),
    # Row 5 is blank; the next rows keep their Excel numbers in the report.
    (6, [text("A6", "LIB-06"), text("B6", "Libro precio con error"), '<c r="C6" t="e"><v>#N/A</v></c>']),
    (7, [number("A7", "7501000000007"), text("B7", "Libro sin unidad conocida"), number("C7", "10"),
         text("D7", "caja")]),
])

NOTES = sheet_xml([(1, [text("A1", "Lista de precios de la tlapalería de prueba")])])

# A sheet whose titles do not say what they are, for the owner to map by hand.
UNTITLED = sheet_xml([
    (1, [text("A1", "Clave"), text("B1", "Artículo largo"), text("C1", "Público")]),
    (2, [text("A2", "LIB-M1"), text("B2", "Libro mapeado a mano"), number("C2", "42")]),
])


def main() -> None:
    write("catalogo.xlsx", [("Notas", "visible", NOTES), ("Productos", "visible", PRODUCTS),
                            ("Sin títulos", "hidden", UNTITLED)])
    write("macros.xlsx", [("Productos", "visible", PRODUCTS)], workbook_type=MACRO_WORKBOOK_TYPE,
          extra={"xl/vbaProject.bin": b"\xd0\xcf\x11\xe0 not a real macro project"})
    write("vinculos.xlsx", [("Productos", "visible", PRODUCTS)], extra={
        "xl/externalLinks/externalLink1.xml":
            f'<?xml version="1.0" encoding="UTF-8"?><externalLink {NS}><externalBook {REL_NS} r:id="rId1"/></externalLink>'})
    write("dtd.xlsx", [("Productos", "visible", sheet_xml(
        [(1, [text("A1", "&lol;")])],
        prolog='<!DOCTYPE worksheet [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]>'))])
    # 40 MB of spaces inside a sheet compress to a few dozen KB: far over the ratio a real sheet has.
    bomb = sheet_xml([TITLES]).replace("<sheetData>", "<sheetData>" + " " * 40_000_000)
    write("bomba.xlsx", [("Productos", "visible", bomb)], compress=zipfile.ZIP_DEFLATED)
    # The signature of an old .xls (OLE2), which is also what Excel writes for a workbook with a password.
    (HERE / "antiguo.xlsx").write_bytes(bytes.fromhex("d0cf11e0a1b11ae1") + b"\0" * 504)


if __name__ == "__main__":
    main()
