from datetime import date

import numpy as np
import zxingcpp

from app.barcode import parse_aamva, read_barcodes

AAMVA = (
    "@\n\x1e\rANSI 636026080102DL00410288ZA03290015DLDAQT64235789\n"
    "DCSSAMPLE\nDDEN\nDACMICHAEL\nDDFN\nDADJOHN\nDDGN\nDCUJR\nDCAD\nDCBK\nDCDPH\n"
    "DBD06062019\nDBB06061986\nDBA12102030\nDBC1\nDAU068 in\nDAYGRN\n"
    "DAG2300 WEST BROAD STREET\nDAIRICHMOND\nDAJVA\nDAK232690000  \nDCF2424244747474786102204\n"
    "DCGUSA\nDCK123456789\nDDAF\nDDB06062018\nDDC06062020\nDDD1\rZAZAA\n"
)


def test_parses_a_us_licence():
    result = parse_aamva(AAMVA, today=date(2026, 12, 9))
    assert result["issuerId"] == "636026"
    assert result["documentNumber"] == "T64235789"
    assert result["surname"] == "SAMPLE"
    assert result["givenNames"] == "MICHAEL"
    assert result["birthDate"] == "1986-06-06"
    assert result["expiryDate"] == "2030-12-10"
    assert result["issueDate"] == "2019-06-06"
    assert result["sex"] == "M"
    assert result["country"] == "USA"
    assert result["region"] == "VA"
    assert result["expired"] is False


def test_reads_canadian_date_order_and_expiry():
    text = AAMVA.replace("DCGUSA", "DCGCAN").replace("DBA12102030", "DBA20201210")
    text = text.replace("DBB06061986", "DBB19860606")
    result = parse_aamva(text, today=date(2026, 12, 9))
    assert result["birthDate"] == "1986-06-06"
    assert result["expiryDate"] == "2020-12-10"
    assert result["expired"] is True


def test_a_name_containing_a_subfile_code_is_not_split():
    # "FIDDLER" contains "ID" followed by "DLE", which looks like a subfile type and element.
    assert parse_aamva(AAMVA.replace("DCSSAMPLE", "DCSFIDDLER"))["surname"] == "FIDDLER"


def test_other_barcode_content_is_not_aamva():
    assert parse_aamva("https://example.com/verify?id=42") is None
    assert parse_aamva("ANSI 636026080102DL") is None


def test_bad_dates_are_dropped():
    assert parse_aamva(AAMVA.replace("DBB06061986", "DBB99999999"))["birthDate"] is None


def _render(text: str, barcode_format) -> np.ndarray:
    barcode = zxingcpp.create_barcode(text, barcode_format)
    code = np.array(barcode.to_image(scale=3))
    return np.pad(code, 40, constant_values=255)


def test_decodes_a_pdf417_licence_from_an_image():
    found = read_barcodes(_render(AAMVA, zxingcpp.BarcodeFormat.PDF417))
    assert len(found) == 1
    assert found[0]["aamva"]["documentNumber"] == "T64235789"
    # Personal data is returned once, parsed, not a second time as raw text.
    assert found[0]["text"] is None


def test_returns_the_text_of_other_codes():
    found = read_barcodes(_render("hello", zxingcpp.BarcodeFormat.QRCode))
    assert found[0]["aamva"] is None and found[0]["text"] == "hello"


def test_an_image_without_codes_gives_nothing():
    assert read_barcodes(np.full((200, 300), 255, np.uint8)) == []
